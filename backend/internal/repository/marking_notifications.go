package repository

import (
	"context"
	"slices"
	"time"
)

// MarkingNotification — уведомление раздела «Маркировки» одному получателю UserID (миграция 000108): Kind — код события,
// Title и Detail — готовый текст, FileID — заказ, BillID — накладная (чья — по Kind; её уже может не быть), к которым ведёт
// ссылка (nil — нет); ReadAt nil — не прочитано.
type MarkingNotification struct {
	ID        int64      `json:"id" gorm:"primaryKey"`
	UserID    int64      `json:"-"`
	Kind      string     `json:"kind"`
	Title     string     `json:"title"`
	Detail    string     `json:"detail"`
	FileID    *int64     `json:"fileId"`
	BillID    *int64     `json:"billId"`
	CreatedAt time.Time  `json:"createdAt" gorm:"default:now()"`
	ReadAt    *time.Time `json:"readAt"`
	// ImporterBillID — только в списке (MarkingNotifications): накладная логистики, из которой импортёр передал коды
	// накладной клиенту BillID, — по ней сайт ведёт с ответа клиента прямо в накладную «Приёмки». 0 — у других видов, у
	// передачи «из всех принятых» и если накладной клиенту уже нет.
	ImporterBillID int64 `json:"importerBillId,omitempty" gorm:"->;-:migration"`
}

// noticeImporterBill — ImporterBillID. Виды — ответ клиента импортёру (service/marking: NoticeClientBillAccepted,
// NoticeClientBillRejected и NoticeClientBillUndone); номер накладной логистики записан в операции передачи, как у MarkingClientShipment.
const noticeImporterBill = `CASE WHEN marking_notifications.kind IN ('client_bill_accepted', 'client_bill_rejected', 'client_bill_undone') THEN COALESCE((
	SELECT (o.items->0->>'importerShipmentId')::bigint FROM marking_client_shipments s JOIN marking_importer_operations o ON o.id = s.operation_id
	WHERE s.id = marking_notifications.bill_id), 0) ELSE 0 END`

// CreateMarkingNotifications — записать те уведомления items, получатель которых сейчас действующий сотрудник с одной из
// ролей roles; остальные молча пропускаются, записывать нечего — ничего. Закрепление и накладная остаются за человеком и после
// смены роли или отключения, а события прежней роли (имя файла, чужой клиент) ему уже не положены.
func (r *Repository) CreateMarkingNotifications(ctx context.Context, roles []string, items []MarkingNotification) error {
	if len(items) == 0 {
		return nil
	}
	users := make([]int64, len(items))
	for i, item := range items {
		users[i] = item.UserID
	}
	var active []int64
	if err := r.db.WithContext(ctx).Model(&User{}).Where("id IN ? AND role IN ? AND disabled_at IS NULL", users, roles).Pluck("id", &active).Error; err != nil {
		return err
	}
	var allowed []MarkingNotification
	for _, item := range items {
		if slices.Contains(active, item.UserID) {
			allowed = append(allowed, item)
		}
	}
	if len(allowed) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).Create(&allowed).Error
}

// MarkingAdmins — id действующих администраторов: им пишутся события, на которые больше некому ответить.
func (r *Repository) MarkingAdmins(ctx context.Context) ([]int64, error) {
	var ids []int64
	err := r.db.WithContext(ctx).Model(&User{}).Where("role = ? AND disabled_at IS NULL", RoleAdmin).Order("id").Pluck("id", &ids).Error
	return ids, err
}

// MarkingMarksOpened — открыты ли маркировки заказа id клиенту (openReadyMarks); заказа нет — false.
func (r *Repository) MarkingMarksOpened(ctx context.Context, id int64) (bool, error) {
	var opened bool
	err := r.db.WithContext(ctx).Raw("SELECT EXISTS (SELECT 1 FROM marking_files WHERE id = ? AND marks_opened_at IS NOT NULL)", id).Scan(&opened).Error
	return opened, err
}

// MarkingImporterOrders — id заказов в работе, закреплённых за сотрудником userID: на модерации и ещё ждут импортёра — есть
// строка без маркировки и без отказа либо просьба автора без ответа (добавить строки, изменить строку: о правке просят как
// раз в заказе, где решение есть по каждой строке). Их некому вести, если он больше не действующий импортёр.
// Заказы, где решение есть по каждой строке, не в счёт: иначе отключение импортёра напоминало бы обо всех, что он когда-то
// закончил. Заказы, которые импортёр создал сам (закрепления у них нет), — MarkingImporterOwnOrders.
func (r *Repository) MarkingImporterOrders(ctx context.Context, userID int64) ([]int64, error) {
	var ids []int64
	err := r.db.WithContext(ctx).Model(&MarkingFile{}).
		Where("assignee_id = ? AND sent_count > 0 AND (received_count + rejected_count < row_count OR rows_asked > 0 OR edit_asked_count > 0)", userID).
		Order("id").Pluck("id", &ids).Error
	return ids, err
}

// MarkingImporterOwnOrders — сколько заказов в работе импортёр userID создал сам и ведёт без закрепления: есть строка без
// маркировки и без отказа либо код, ещё не отправленный логистике (в своём заказе автор-импортёр сам наносит и отправляет
// коды; принятые им коды — дело его склада, не заказа). За другим импортёром такие заказы не закрепить (AssignMarkingFile) —
// их передают другому целиком (TransferMarkingFile). Сотрудник сейчас не импортёр (клиент, поставщик; импортёр, которому сменили роль) — 0: его
// заказы закрепить можно, как любые.
func (r *Repository) MarkingImporterOwnOrders(ctx context.Context, userID int64) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).Model(&MarkingFile{}).
		Where("created_by = ? AND assignee_id IS NULL", userID).
		Where("received_count + rejected_count < row_count OR EXISTS (SELECT 1 FROM marking_codes c WHERE c.file_id = marking_files.id AND c.shipment_id IS NULL)").
		Where("EXISTS (SELECT 1 FROM users u WHERE u.id = marking_files.created_by AND u.role = ?)", RoleImporter).Count(&count).Error
	return count, err
}

// MarkingWaitingBills — накладные, которые ждут решения сотрудника: адресованные ему как логисту (Cargo), импортёру (Importer)
// и клиенту (Client). Его отключат, удалят или сменят роль — система их отклонит (rejectCargoShipments и др.).
type MarkingWaitingBills struct{ Cargo, Importer, Client []int64 }

// MarkingWaitingBills — id накладных, ждущих решения сотрудника userID, по видам.
func (r *Repository) MarkingWaitingBills(ctx context.Context, userID int64) (MarkingWaitingBills, error) {
	var bills MarkingWaitingBills
	for _, list := range []struct {
		table, column string
		ids           *[]int64
	}{{"marking_shipments", "cargo_id", &bills.Cargo}, {"marking_importer_shipments", "importer_id", &bills.Importer}, {"marking_client_shipments", "client_id", &bills.Client}} {
		err := r.db.WithContext(ctx).Table(list.table).Where(list.column+" = ? AND status = ?", userID, MarkingShipmentSent).Order("id").Pluck("id", list.ids).Error
		if err != nil {
			return MarkingWaitingBills{}, err
		}
	}
	return bills, nil
}

// SetMarkingShipmentSender — накладную логистике id отправил за клиента сотрудник userID (MarkingShipment.SentBy).
func (r *Repository) SetMarkingShipmentSender(ctx context.Context, id, userID int64) error {
	return r.db.WithContext(ctx).Model(&MarkingShipment{}).Where("id = ?", id).Update("sent_by", userID).Error
}

// JoinMarkingNotification — вместо нового уведомления n заменить вид и текст прежнего: последнего уведомления видов among того
// же получателя (n.UserID) о той же накладной (n.BillID), если оно вида kind, не прочитано и записано не раньше чем within
// назад, — два шага одного действия дают одно уведомление. among — все виды событий этой накладной (номера накладных разных
// таблиц совпадают): после kind было другое событие — он устарел и не подходит. Получатель, как в
// CreateMarkingNotifications, — только действующий сотрудник одной из ролей roles. Не подошло — false, ничего не изменено.
func (r *Repository) JoinMarkingNotification(ctx context.Context, roles []string, kind string, among []string, within time.Duration, n MarkingNotification) (bool, error) {
	result := r.db.WithContext(ctx).Exec(`UPDATE marking_notifications SET kind = ?, title = ?, detail = ?
		WHERE id = (SELECT id FROM marking_notifications WHERE user_id = ? AND bill_id = ? AND kind IN ? ORDER BY id DESC LIMIT 1)
			AND kind = ? AND read_at IS NULL AND created_at >= now() - make_interval(secs => ?)
			AND EXISTS (SELECT 1 FROM users u WHERE u.id = marking_notifications.user_id AND u.role IN ? AND u.disabled_at IS NULL)`,
		n.Kind, n.Title, n.Detail, n.UserID, n.BillID, among, kind, within.Seconds(), roles)
	return result.RowsAffected == 1, result.Error
}

// MarkingNotifications — уведомления сотрудника userID, новые сверху, не больше limit; before > 0 — только старше
// уведомления before (следующая страница).
func (r *Repository) MarkingNotifications(ctx context.Context, userID, before int64, limit int) ([]MarkingNotification, error) {
	items := []MarkingNotification{}
	query := r.db.WithContext(ctx).Where("user_id = ?", userID)
	if before > 0 {
		query = query.Where("id < ?", before)
	}
	err := query.Select("marking_notifications.*, " + noticeImporterBill + " AS importer_bill_id").Order("id DESC").Limit(limit).Find(&items).Error
	return items, err
}

// DeleteMarkingNotifications — удалить уведомления вида kind с накладной billID у всех получателей, и прочитанные: то, на что
// они вели, больше не открыть. Нет таких — ничего.
func (r *Repository) DeleteMarkingNotifications(ctx context.Context, kind string, billID int64) error {
	return r.db.WithContext(ctx).Where("kind = ? AND bill_id = ?", kind, billID).Delete(&MarkingNotification{}).Error
}

// MarkingNotificationsUnread — сколько у сотрудника userID непрочитанных уведомлений.
func (r *Repository) MarkingNotificationsUnread(ctx context.Context, userID int64) (int, error) {
	var count int64
	err := r.db.WithContext(ctx).Model(&MarkingNotification{}).Where("user_id = ? AND read_at IS NULL", userID).Count(&count).Error
	return int(count), err
}

// ReadMarkingBillNotifications — отметить прочитанными непрочитанные уведомления сотрудника userID видов kinds о накладной
// billID. Номера накладных из разных таблиц совпадают: чья она, решают kinds.
func (r *Repository) ReadMarkingBillNotifications(ctx context.Context, userID int64, kinds []string, billID int64) error {
	return r.db.WithContext(ctx).Model(&MarkingNotification{}).Where("user_id = ? AND kind IN ? AND bill_id = ? AND read_at IS NULL", userID, kinds, billID).
		Update("read_at", time.Now()).Error
}

// ReadMarkingFileNotifications — отметить прочитанными непрочитанные уведомления сотрудника userID вида kind о заказе fileID.
func (r *Repository) ReadMarkingFileNotifications(ctx context.Context, userID int64, kind string, fileID int64) error {
	return r.db.WithContext(ctx).Model(&MarkingNotification{}).Where("user_id = ? AND kind = ? AND file_id = ? AND read_at IS NULL", userID, kind, fileID).
		Update("read_at", time.Now()).Error
}

// ReadMarkingNotifications — отметить непрочитанные уведомления сотрудника userID прочитанными: ids, а пусто — все. Чужие id
// не затрагиваются.
func (r *Repository) ReadMarkingNotifications(ctx context.Context, userID int64, ids []int64) error {
	query := r.db.WithContext(ctx).Model(&MarkingNotification{}).Where("user_id = ? AND read_at IS NULL", userID)
	if len(ids) > 0 {
		query = query.Where("id IN ?", ids)
	}
	return query.Update("read_at", time.Now()).Error
}
