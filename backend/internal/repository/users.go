package repository

// Users and login sessions (session tokens are stored hashed).

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (r *Repository) UserByEmail(ctx context.Context, email string) (User, error) {
	var user User
	err := r.db.WithContext(ctx).Where("email = ?", normalizeEmail(email)).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return User{}, ErrNotFound
	}
	return user, err
}

// CreateUser creates an employee with the default invoicer role.
func (r *Repository) CreateUser(ctx context.Context, email, passwordHash string, name ...string) (User, error) {
	displayName := ""
	if len(name) > 0 {
		displayName = name[0]
	}
	return r.CreateUserWithRole(ctx, email, passwordHash, displayName, RoleInvoicer)
}

func (r *Repository) CreateUserWithRole(ctx context.Context, email, passwordHash, name, role string) (User, error) {
	return r.CreateEmployee(ctx, User{Name: name, Email: email, PasswordHash: passwordHash, Role: role})
}

// CreateEmployee создаёт сотрудника со всеми полями user (в том числе Company) одной записью.
func (r *Repository) CreateEmployee(ctx context.Context, user User) (User, error) {
	user.Name, user.Email = strings.TrimSpace(user.Name), normalizeEmail(user.Email)
	if err := r.db.WithContext(ctx).Create(&user).Error; err != nil {
		return User{}, err
	}
	return user, nil
}

func (r *Repository) UserByID(ctx context.Context, id int64) (User, error) {
	var user User
	err := r.db.WithContext(ctx).First(&user, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return User{}, ErrNotFound
	}
	return user, err
}

func (r *Repository) ListUsers(ctx context.Context) ([]User, error) {
	var users []User
	err := r.db.WithContext(ctx).Order("id").Find(&users).Error
	return users, err
}

// EstimateCountsByUser — сколько смет товаров у каждого сотрудника.
func (r *Repository) EstimateCountsByUser(ctx context.Context) (map[int64]int64, error) {
	var rows []struct {
		UserID int64
		Count  int64
	}
	if err := r.db.WithContext(ctx).Model(&GoodsEstimate{}).Select("user_id, count(*) AS count").Group("user_id").Scan(&rows).Error; err != nil {
		return nil, err
	}
	counts := make(map[int64]int64, len(rows))
	for _, row := range rows {
		counts[row.UserID] = row.Count
	}
	return counts, nil
}

// MarkingCodesHeldError — удалить сотрудника или сменить ему роль нельзя: за ним Count кодов маркировки, которые после
// этого застряли бы (markingCodesHeld).
type MarkingCodesHeldError struct{ Count int64 }

func (e *MarkingCodesHeldError) Error() string {
	return fmt.Sprintf("user holds %d marking codes", e.Count)
}

// markingCodesHeld — в транзакции tx, где сотрудник id уже под FOR UPDATE: за ним есть коды маркировки —
// *MarkingCodesHeldError с их числом. Удаление (from и to — "") — роль не важна: её могли сменить раньше. Как логист — принятые им и ещё не
// принятые импортёром (ждущие его приёмки отказ вернёт логисту), как импортёр — принятые им и ещё не у клиента
// (markingHanded; ждущие приёмки клиентом отказ вернёт импортёру). Как владелец кодов заказа (markingHolder: клиент или
// поставщик) — ещё не отправленные и ждущие приёмки логистом, кто бы их ни отправил (отказ вернёт их ему). Клиентом его заказа
// указан другой клиент — не в счёт: после удаления заказ ведёт тот. Заказ сотрудника, ещё не открытый клиенту, — тоже:
// владельца у него нет, администратор выберет другого клиента. Передачи, унаследованные от удалённых раньше логиста и
// импортёра (…_deleted_name), не в счёт: иначе администратора-наследника было бы не удалить; владельцем кодов
// унаследованных заказов markingHolder администратора не считает.
//
// Приёмка логистом и импортёром сотрудника в users не блокирует, только передачу (FOR UPDATE), поэтому сначала — его
// ждущие передачи, по id, как в rejectCargoShipments и rejectImporterShipments: начатая приёмка закончится и попадёт в
// счёт, новая дождётся удаления. Отправка импортёру, операции импортёра и отмена приёмки берут KEY SHARE сотрудника —
// их держит его FOR UPDATE; остальные решения (импортёра, клиента) кодов за ним не прибавляют.
// Владелец кодов: выдачу кодов, открытие заказа и отправку логисту держат его заказы, заблокированные в DeleteUser,
// назначение его клиентом заказа — его FOR UPDATE (внешний ключ). Передачи его заказов не блокируются: ждущий
// код и код, возвращённый отказом, недостачей или отзывом, — оба в счёте, а незаконченная приёмка даст лишь отказ в удалении.
// Смена роли (UpdateUser) from на to — блокировки те же, но в счёте только то, чем он распоряжается в роли from и потеряет в
// to: принятое логистом — только у логиста, импортёром — только у импортёра (оставшееся от прежней роли не держит: иначе её
// было бы не вернуть), коды заказов — у клиента и поставщика; между этими двумя ролями созданные им заказы остаются за ним
// (markingHolder), а заказы сотрудников, где он клиент, — нет.
// ponytail: OR по разным таблицам — просмотр всех кодов; два запроса по индексам передач, если удаление станет медленным.
func markingCodesHeld(tx *gorm.DB, id int64, from, to string) error {
	for _, own := range []string{"marking_shipments WHERE cargo_id", "marking_importer_shipments WHERE importer_id"} {
		var locked []int64
		if err := tx.Raw(`SELECT id FROM `+own+` = ? AND status = ? ORDER BY id FOR UPDATE`, id, MarkingShipmentSent).Scan(&locked).Error; err != nil {
			return fmt.Errorf("lock user marking shipments: %w", err)
		}
	}
	var count int64
	if err := tx.Raw(`SELECT count(*) FROM marking_codes c
		LEFT JOIN marking_shipments s ON s.id = c.shipment_id
		LEFT JOIN marking_importer_shipments i ON i.id = c.importer_shipment_id
		LEFT JOIN marking_client_shipments k ON k.id = c.client_shipment_id
		WHERE (? AND s.cargo_id = ? AND s.cargo_deleted_name IS NULL AND (c.cargo_accepted OR s.status = ?)
				AND (c.importer_shipment_id IS NULL OR i.status = ?))
			OR (? AND i.importer_id = ? AND i.importer_deleted_name IS NULL AND i.status = ? AND NOT (`+markingHanded+`))
			OR (c.file_id IN (SELECT f.id FROM marking_files f
					WHERE (f.created_by = ? OR f.client_id = ?) AND `+markingHolder+` = ? AND NOT (? AND f.created_by = ?)
						AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id = f.client_id AND o.id <> ? AND o.role = '`+RoleClient+`'))
				AND (c.shipment_id IS NULL OR (s.status = ? AND NOT c.cargo_accepted)))`,
		from == "" || from == RoleCargo, id, MarkingShipmentAccepted, MarkingShipmentSent,
		from == "" || from == RoleImporter, id, MarkingShipmentAccepted, MarkingShipmentAccepted,
		id, id, id, OrderAuthorRole(to), id, id, MarkingShipmentSent).Scan(&count).Error; err != nil {
		return fmt.Errorf("count user marking codes: %w", err)
	}
	if count > 0 {
		return &MarkingCodesHeldError{Count: count}
	}
	return nil
}

// lockUserMarkingFiles — в транзакции tx блокирует заказы маркировок сотрудника id (удаление и смена роли) по id, как
// CreateMarkingShipment: UPDATE в DeleteUser взял бы их в порядке обхода, и одновременная передача из нескольких его
// заказов могла бы ждать его по кругу. Заказы, где он клиент или импортёр, — тоже: удаление сотрудника обнулит их ссылки
// (ON DELETE SET NULL) уже после накладных клиентам, и одновременные удаления клиента и импортёра одного заказа ждали бы
// друг друга.
func lockUserMarkingFiles(tx *gorm.DB, id int64) error {
	var locked []int64
	return tx.Raw(`SELECT id FROM marking_files WHERE created_by = ? OR client_id = ? OR assignee_id = ? ORDER BY id FOR NO KEY UPDATE`, id, id, id).
		Scan(&locked).Error
}

// DeleteUser удаляет сотрудника в одной транзакции. За ним коды маркировки, которые ещё не переданы дальше
// (markingCodesHeld), — *MarkingCodesHeldError, ничего не изменено: у наследника нет ни склада логиста, ни склада
// импортёра, ни склада клиента. Его сметы, документы переводчика, файлы маркировок, передачи кодов
// карго и авторство
// записей справочников переходят к heirID (администратору, который удаляет): иначе сметы удалились бы вместе с
// сотрудником (ON DELETE CASCADE), а записи справочников не дали бы его удалить. Передачи, адресованные ему как карго
// и ещё ждущие приёмки (sent), сначала отклоняются с причиной «Карго удалён», их коды возвращаются на склад клиента.
// Передачи карго импортёрам — так же; ждущие приёмки удаляемым импортёром отклоняются («Импортёр удалён»), коды
// возвращаются к карго. Операции импортёра (ввод в оборот, передача клиенту) — тоже наследнику, с именем удалённого.
// Накладные клиентам — так же: ждущие приёмки удаляемым клиентом отклоняются («Клиент удалён»), коды — импортёру.
// Сессии удаляются каскадом, в керамике и журналах загрузок ссылка обнуляется. Возвращает число
// переданных смет.
func (r *Repository) DeleteUser(ctx context.Context, id, heirID int64) (int64, error) {
	var moved int64
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&GoodsEstimate{}).Where("user_id = ?", id).Update("user_id", heirID)
		if result.Error != nil {
			return result.Error
		}
		moved = result.RowsAffected
		for _, table := range []string{"product_directory_entries"} {
			for _, column := range []string{"created_by", "updated_by", "archived_by"} {
				if err := tx.Table(table).Where(column+" = ?", id).Update(column, heirID).Error; err != nil {
					return err
				}
			}
		}
		if err := lockUserMarkingFiles(tx, id); err != nil {
			return err
		}
		// Сотрудник — под FOR UPDATE раньше его передач, как в UpdateUser: одновременные отправка ему (CreateMarkingShipment)
		// и отмена им приёмки (UndoMarkingShipmentRows) держат его KEY SHARE до конца — их передачи отклоняются ниже, а
		// начавшиеся позже его уже не найдут. После заказов — как в CreateMarkingShipment (заказы, затем users).
		var lockedUser []int64
		if err := tx.Raw(`SELECT id FROM users WHERE id = ? FOR UPDATE`, id).Scan(&lockedUser).Error; err != nil {
			return err
		}
		if err := markingCodesHeld(tx, id, "", ""); err != nil {
			return err
		}
		// Файлы маркировок видит только загрузивший: без передачи они стали бы ничьими (created_by NULL) и недоступными.
		for _, table := range []string{"translator_documents", "marking_files"} {
			if err := tx.Table(table).Where("created_by = ?", id).Update("created_by", heirID).Error; err != nil {
				return err
			}
		}
		// Передачи, ещё ждущие приёмки удаляемым карго, отклоняются: администратор их не примет и не отклонит, коды клиента
		// зависли бы навсегда. До переназначения cargo_id наследнику.
		if err := rejectCargoShipments(tx, id, "Логистика удалена"); err != nil {
			return err
		}
		// Во все его передачи как карго (любой статус) — его имя (или email): после переназначения cargo_id указывает на
		// наследника, чьё имя клиенту не показывается, а клиент видит, у кого его коды. Уже сохранённое не перезаписывается:
		// удаление самого наследника оставляет имя настоящего карго.
		if err := tx.Exec(`UPDATE marking_shipments SET cargo_deleted_name = (SELECT COALESCE(NULLIF(name, ''), email) FROM users WHERE id = ?)
			WHERE cargo_id = ? AND cargo_deleted_name IS NULL`, id, id).Error; err != nil {
			return err
		}
		// Так же — имя удаляемого клиента в его накладных: логист и «Склад» администратора видят, чья накладная, а не наследника.
		if err := tx.Exec(`UPDATE marking_shipments SET client_deleted_name = (SELECT COALESCE(NULLIF(name, ''), email) FROM users WHERE id = ?)
			WHERE client_id = ? AND client_deleted_name IS NULL`, id, id).Error; err != nil {
			return err
		}
		// Остальные передачи кодов карго (клиент и карго — NOT NULL без ON DELETE) — тоже heirID: история передач не теряется.
		// Ключ запроса удалённого клиента больше не нужен, а у наследника столкнулся бы с таким же ключом передач другого
		// удалённого клиента (уникален по client_id, request_key) — обнуляется.
		if err := tx.Table("marking_shipments").Where("client_id = ?", id).Updates(map[string]any{"client_id": heirID, "request_key": nil}).Error; err != nil {
			return err
		}
		if err := tx.Table("marking_shipments").Where("cargo_id = ?", id).Update("cargo_id", heirID).Error; err != nil {
			return err
		}
		// Передачи карго импортёрам (миграция 000090) — так же. Ждущие приёмки удаляемым импортёром отклоняются системой,
		// коды возвращаются к карго; ждущих от удаляемого карго здесь нет (markingCodesHeld). Имена удалённых карго и
		// импортёра (у него — компания, markingImporterName) сохраняются один раз; ключ запроса удалённого карго обнуляется (уникален по cargo_id, request_key).
		if err := rejectImporterShipments(tx, id, "Импортёр удалён"); err != nil {
			return err
		}
		for _, column := range []string{"cargo", "importer"} {
			if err := tx.Exec(`UPDATE marking_importer_shipments SET `+column+`_deleted_name = (SELECT COALESCE(`+markingImporterName("users")+`) FROM users WHERE id = ?)
				WHERE `+column+`_id = ? AND `+column+`_deleted_name IS NULL`, id, id).Error; err != nil {
				return err
			}
		}
		if err := tx.Table("marking_importer_shipments").Where("cargo_id = ?", id).Updates(map[string]any{"cargo_id": heirID, "request_key": nil}).Error; err != nil {
			return err
		}
		if err := tx.Table("marking_importer_shipments").Where("importer_id = ?", id).Update("importer_id", heirID).Error; err != nil {
			return err
		}
		// Операции импортёра — ввод в оборот и передача клиенту (миграция 000092) — так же: имя сохраняется один раз,
		// importer_id — наследник, ключ запроса обнуляется (уникален по importer_id, kind, request_key).
		if err := tx.Exec(`UPDATE marking_importer_operations SET importer_deleted_name = (SELECT COALESCE(`+markingImporterName("users")+`) FROM users WHERE id = ?)
			WHERE importer_id = ? AND importer_deleted_name IS NULL`, id, id).Error; err != nil {
			return err
		}
		if err := tx.Table("marking_importer_operations").Where("importer_id = ?", id).Updates(map[string]any{"importer_id": heirID, "request_key": nil}).Error; err != nil {
			return err
		}
		// Накладные клиентам (миграция 000098) — так же: ждущие приёмки удаляемым клиентом отклоняются системой, имена
		// удалённых сохраняются один раз, id — наследник. Все его накладные — сначала блокировкой по id: одновременное
		// удаление другой их стороны берёт те же строки в том же порядке.
		var lockedShipments []int64
		if err := tx.Raw(`SELECT id FROM marking_client_shipments WHERE client_id = ? OR importer_id = ? ORDER BY id FOR UPDATE`, id, id).
			Scan(&lockedShipments).Error; err != nil {
			return err
		}
		if err := rejectClientShipments(tx, id, "Клиент удалён"); err != nil {
			return err
		}
		for _, column := range []string{"client", "importer"} {
			if err := tx.Exec(`UPDATE marking_client_shipments SET `+column+`_id = ?,
				`+column+`_deleted_name = COALESCE(`+column+`_deleted_name, (SELECT COALESCE(`+markingImporterName("users")+`) FROM users WHERE id = ?))
				WHERE `+column+`_id = ?`, heirID, id, id).Error; err != nil {
				return err
			}
		}
		deleted := tx.Delete(&User{}, id)
		if deleted.Error != nil {
			return deleted.Error
		}
		if deleted.RowsAffected == 0 {
			return ErrNotFound
		}
		return nil
	})
	return moved, err
}

// UpdateUser changes only the given columns (role, name, company, email, password_hash, disabled_at). Смена роли, когда за
// сотрудником в прежней роли коды маркировки, которых он в новой лишится (markingCodesHeld), — *MarkingCodesHeldError,
// ничего не изменено: он не увидит их и не передаст дальше; блокировки — как в DeleteUser (заказы, потом сотрудник, потом его передачи). Ждущие его
// приёмки передачи — не за ним и смене роли не мешают. Отключить можно всегда. Карго, которого этим
// заблокировали или лишили роли cargo, той же транзакцией теряет ждущие приёмки передачи: они отклоняются, коды
// возвращаются на склад клиента (rejectCargoShipments); импортёр так же теряет ждущие приёмки передачи от карго — их
// коды возвращаются к карго (rejectImporterShipments); клиент — накладные от импортёра, коды — импортёру
// (rejectClientShipments).
func (r *Repository) UpdateUser(ctx context.Context, id int64, changes map[string]any) (User, error) {
	if email, ok := changes["email"].(string); ok {
		changes["email"] = normalizeEmail(email)
	}
	changes["updated_at"] = time.Now().UTC()
	var user User
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		role, changesRole := changes["role"].(string)
		if changesRole {
			if err := lockUserMarkingFiles(tx, id); err != nil {
				return err
			}
		}
		var before User
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&before, id).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if changesRole && role != before.Role {
			if err := markingCodesHeld(tx, id, before.Role, role); err != nil {
				return err
			}
		}
		if err := tx.Model(&User{}).Where("id = ?", id).Updates(changes).Error; err != nil {
			return err
		}
		if err := tx.First(&user, id).Error; err != nil {
			return err
		}
		if note := cargoLeftNote(before, user); note != "" {
			return rejectCargoShipments(tx, id, note)
		}
		if note := importerLeftNote(before, user); note != "" {
			return rejectImporterShipments(tx, id, note)
		}
		if note := clientLeftNote(before, user); note != "" {
			return rejectClientShipments(tx, id, note)
		}
		return nil
	})
	if err != nil {
		return User{}, err
	}
	return user, nil
}

// cargoLeftNote — причина отклонения ждущих передач карго, если изменение сотрудника (before → after) сняло его с
// работы карго: был карго и его заблокировали или дали другую роль; иначе "" (имя, пароль, разблокировка — не трогают).
func cargoLeftNote(before, after User) string {
	switch {
	case before.Role != RoleCargo:
		return ""
	case before.DisabledAt == nil && after.DisabledAt != nil:
		return "Логистика отключена"
	case after.Role != RoleCargo:
		return "Сотрудник больше не логистика"
	}
	return ""
}

// importerLeftNote — как cargoLeftNote, для импортёра: причина отклонения ждущих передач карго импортёру
// (rejectImporterShipments), если его заблокировали или дали другую роль; иначе "".
func importerLeftNote(before, after User) string {
	switch {
	case before.Role != RoleImporter:
		return ""
	case before.DisabledAt == nil && after.DisabledAt != nil:
		return "Импортёр отключён"
	case after.Role != RoleImporter:
		return "Сотрудник больше не импортёр"
	}
	return ""
}

// clientLeftNote — как cargoLeftNote, для клиента: причина отклонения ждущих накладных импортёра
// (rejectClientShipments), если его отключили или дали другую роль; иначе "".
func clientLeftNote(before, after User) string {
	switch {
	case before.Role != RoleClient:
		return ""
	case before.DisabledAt == nil && after.DisabledAt != nil:
		return "Клиент отключён"
	case after.Role != RoleClient:
		return "Сотрудник больше не клиент"
	}
	return ""
}

func (r *Repository) CountActiveAdmins(ctx context.Context) (int64, error) {
	var count int64
	err := r.db.WithContext(ctx).Model(&User{}).Where("role = ? AND disabled_at IS NULL", RoleAdmin).Count(&count).Error
	return count, err
}

// DeleteUserSessions logs the employee out everywhere (after blocking or a password change).
func (r *Repository) DeleteUserSessions(ctx context.Context, userID int64) error {
	return r.db.WithContext(ctx).Where("user_id = ?", userID).Delete(&Session{}).Error
}

func (r *Repository) CreateSession(ctx context.Context, token string, userID int64, expiresAt time.Time) error {
	// Попутно чистим истёкшие сессии. Ошибку не возвращаем: вход не должен
	// падать из-за уборки, а истёкшие сессии и так не принимаются.
	_ = r.db.WithContext(ctx).Where("expires_at < ?", time.Now().UTC()).Delete(&Session{}).Error
	return r.db.WithContext(ctx).Create(&Session{
		TokenHash: hashToken(token),
		UserID:    userID,
		ExpiresAt: expiresAt,
	}).Error
}

func (r *Repository) DeleteSession(ctx context.Context, token string) error {
	return r.db.WithContext(ctx).Where("token_hash = ?", hashToken(token)).Delete(&Session{}).Error
}

func (r *Repository) UserBySessionToken(ctx context.Context, token string) (User, error) {
	var session Session
	err := r.db.WithContext(ctx).Where("token_hash = ? AND expires_at > ?", hashToken(token), time.Now().UTC()).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, err
	}
	var user User
	// A blocked employee's sessions stop working immediately.
	err = r.db.WithContext(ctx).Where("disabled_at IS NULL").First(&user, session.UserID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return User{}, ErrNotFound
	}
	return user, err
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return stringEncodeHex(sum[:])
}

func stringEncodeHex(value []byte) string {
	const hex = "0123456789abcdef"
	result := make([]byte, len(value)*2)
	for i, b := range value {
		result[i*2] = hex[b>>4]
		result[i*2+1] = hex[b&0x0f]
	}
	return string(result)
}

func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}
