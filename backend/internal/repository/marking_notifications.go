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
}

// CreateMarkingNotifications — записать те уведомления items, получатель которых сейчас действующий сотрудник с ролью
// role; остальные молча пропускаются, записывать нечего — ничего. Закрепление и накладная остаются за человеком и после смены
// роли или отключения, а события прежней роли (имя файла, чужой клиент) ему уже не положены.
func (r *Repository) CreateMarkingNotifications(ctx context.Context, role string, items []MarkingNotification) error {
	if len(items) == 0 {
		return nil
	}
	users := make([]int64, len(items))
	for i, item := range items {
		users[i] = item.UserID
	}
	var active []int64
	if err := r.db.WithContext(ctx).Model(&User{}).Where("id IN ? AND role = ? AND disabled_at IS NULL", users, role).Pluck("id", &active).Error; err != nil {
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

// MarkingNotifications — уведомления сотрудника userID, новые сверху, не больше limit; before > 0 — только старше
// уведомления before (следующая страница).
func (r *Repository) MarkingNotifications(ctx context.Context, userID, before int64, limit int) ([]MarkingNotification, error) {
	items := []MarkingNotification{}
	query := r.db.WithContext(ctx).Where("user_id = ?", userID)
	if before > 0 {
		query = query.Where("id < ?", before)
	}
	err := query.Order("id DESC").Limit(limit).Find(&items).Error
	return items, err
}

// MarkingNotificationsUnread — сколько у сотрудника userID непрочитанных уведомлений.
func (r *Repository) MarkingNotificationsUnread(ctx context.Context, userID int64) (int, error) {
	var count int64
	err := r.db.WithContext(ctx).Model(&MarkingNotification{}).Where("user_id = ? AND read_at IS NULL", userID).Count(&count).Error
	return int(count), err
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
