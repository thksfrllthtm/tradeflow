package repository

// Маркировки: решения человека «текст из файла → значение списка сайта» по полю (миграция 000073) и загруженные
// файлы (миграция 000074).

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
)

// MarkingFile — загруженный файл: таблица (TableRows) одним jsonb, счётчики для списка, итог последней проверки.
type MarkingFile struct {
	ID          int64 `gorm:"primaryKey"`
	Name        string
	Sheets      JSON `gorm:"type:jsonb"`
	Sheet       string
	TableRows   JSON `gorm:"type:jsonb"`
	RowCount    int
	ReadyCount  int
	AskCount    int
	Remarks     JSON `gorm:"type:jsonb"`
	RemarkCount int
	CheckCount  int
	CheckAI     JSON `gorm:"column:check_ai;type:jsonb"`
	CheckedAt   *time.Time
	ExportedAt  *time.Time
	SourceKey   string
	CreatedBy   *int64
	CreatedAt   time.Time `gorm:"default:now()"`
	UpdatedAt   time.Time `gorm:"default:now()"`
	// CreatedByName — имя (или email) загрузившего; только чтение (MarkingFile), в таблице колонки нет.
	CreatedByName string `gorm:"->;-:migration"`
}

func (MarkingFile) TableName() string { return "marking_files" }

// MarkingFileSummary — строка списка файлов (без таблицы).
type MarkingFileSummary struct {
	ID            int64      `json:"id"`
	Name          string     `json:"name"`
	Sheet         string     `json:"sheet"`
	Rows          int        `json:"rows"`
	Ready         int        `json:"ready"`
	Ask           int        `json:"ask"`
	Checked       bool       `json:"checked"`
	Remarks       int        `json:"remarks"`
	ExportedAt    *time.Time `json:"exportedAt"`
	HasSource     bool       `json:"hasSource"`
	CreatedByName string     `json:"createdByName"`
	CreatedAt     time.Time  `json:"createdAt"`
}

func (r *Repository) CreateMarkingFile(ctx context.Context, file *MarkingFile) error {
	return r.db.WithContext(ctx).Create(file).Error
}

// MarkingFiles — файлы сотрудника userID; AllUsers (администратор) — файлы всех.
// ponytail: без постраничной выдачи — последние 200 файлов; добавить offset, когда их станет больше.
func (r *Repository) MarkingFiles(ctx context.Context, userID int64) ([]MarkingFileSummary, error) {
	items := []MarkingFileSummary{}
	query := r.db.WithContext(ctx).Table("marking_files AS f").Joins("LEFT JOIN users u ON u.id = f.created_by")
	if userID != AllUsers {
		query = query.Where("f.created_by = ?", userID)
	}
	err := query.
		Select(`f.id, f.name, f.sheet, f.row_count AS rows, f.ready_count AS ready, f.ask_count AS ask,
			f.checked_at IS NOT NULL AS checked, f.remark_count AS remarks, f.exported_at, f.source_key <> '' AS has_source,
			COALESCE(NULLIF(u.name, ''), u.email, '') AS created_by_name, f.created_at`).
		Order("f.created_at DESC, f.id DESC").Limit(200).Scan(&items).Error
	return items, err
}

// MarkingFileOwner — кто загрузил файл; файла нет или загрузивший неизвестен (created_by NULL) — ErrNotFound.
func (r *Repository) MarkingFileOwner(ctx context.Context, id int64) (int64, error) {
	var owners []*int64
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Pluck("created_by", &owners).Error; err != nil {
		return 0, err
	}
	if len(owners) == 0 || owners[0] == nil {
		return 0, ErrNotFound
	}
	return *owners[0], nil
}

func (r *Repository) MarkingFile(ctx context.Context, id int64) (MarkingFile, error) {
	var file MarkingFile
	err := r.db.WithContext(ctx).Table("marking_files AS f").Joins("LEFT JOIN users u ON u.id = f.created_by").
		Select("f.*, COALESCE(NULLIF(u.name, ''), u.email, '') AS created_by_name").Where("f.id = ?", id).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return file, ErrNotFound
	}
	return file, err
}

// updateMarkingFile — изменить колонки файла; файла нет — ErrNotFound.
func (r *Repository) updateMarkingFile(ctx context.Context, id int64, values map[string]any) error {
	values["updated_at"] = time.Now()
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Updates(values)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

func (r *Repository) SetMarkingFileSource(ctx context.Context, id int64, key string) error {
	return r.updateMarkingFile(ctx, id, map[string]any{"source_key": key})
}

var (
	// ErrMarkingSheetChanged — лист записи уже не тот, к которому относятся сохраняемые данные: ничего не записано.
	ErrMarkingSheetChanged = errors.New("marking file sheet changed")
	// ErrMarkingTableNotEmpty — пустая таблица поверх непустой: ничего не записано.
	ErrMarkingTableNotEmpty = errors.New("marking file table is not empty")
)

// updateMarkingFileOnSheet — изменить колонки файла, только если его лист всё ещё sheet (условие в самом UPDATE) и
// выполнено условие where ("" — без него). Не изменено: файла нет — ErrNotFound, лист другой — ErrMarkingSheetChanged,
// иначе — otherwise. Причина читается после UPDATE и решает только, какую ошибку вернуть.
func (r *Repository) updateMarkingFileOnSheet(ctx context.Context, id int64, sheet, where string, values map[string]any, otherwise error) error {
	values["updated_at"] = time.Now()
	query := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND sheet = ?", id, sheet)
	if where != "" {
		query = query.Where(where)
	}
	result := query.Updates(values)
	if result.Error != nil || result.RowsAffected > 0 {
		return result.Error
	}
	var current []string
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ?", id).Pluck("sheet", &current).Error; err != nil {
		return err
	}
	switch {
	case len(current) == 0:
		return ErrNotFound
	case current[0] != sheet:
		return ErrMarkingSheetChanged
	}
	return otherwise
}

// SaveMarkingTable — таблица и её счётчики, только если лист записи — file.Sheet; пустая таблица (RowCount 0) —
// только поверх пустой (иначе ErrMarkingTableNotEmpty). withRemarks — ещё и неразобранные замечания с их числом.
func (r *Repository) SaveMarkingTable(ctx context.Context, file *MarkingFile, withRemarks bool) error {
	values := map[string]any{"table_rows": file.TableRows, "row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount}
	if withRemarks {
		values["remarks"], values["remark_count"] = file.Remarks, file.RemarkCount
	}
	if file.RowCount == 0 {
		return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, "row_count = 0", values, ErrMarkingTableNotEmpty)
	}
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, "", values, ErrMarkingSheetChanged)
}

// ReplaceMarkingSheet — таблица, разобранная заново по другому листу: проверка и отметка о выгрузке сбрасываются.
func (r *Repository) ReplaceMarkingSheet(ctx context.Context, file *MarkingFile) error {
	return r.updateMarkingFile(ctx, file.ID, map[string]any{
		"sheets": file.Sheets, "sheet": file.Sheet, "table_rows": file.TableRows,
		"row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"remarks": JSON("[]"), "remark_count": 0, "check_count": 0, "check_ai": JSON("{}"),
		"checked_at": nil, "exported_at": nil,
	})
}

// SaveMarkingCheck — итог проверки: замечания, их число, сколько сочетаний проверено, итог ИИ; время — сейчас.
// Только если лист записи — file.Sheet (проверяли его строки), иначе ErrMarkingSheetChanged.
func (r *Repository) SaveMarkingCheck(ctx context.Context, file *MarkingFile) error {
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, "", map[string]any{
		"remarks": file.Remarks, "remark_count": file.RemarkCount, "check_count": file.CheckCount, "check_ai": file.CheckAI,
		"checked_at": time.Now(),
	}, ErrMarkingSheetChanged)
}

// MarkingSourceKeys — ключи исходников в хранилище, на которые ссылается хотя бы один файл (для сборки мусора).
func (r *Repository) MarkingSourceKeys(ctx context.Context) (map[string]bool, error) {
	var refs []string
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("source_key <> ''").Pluck("source_key", &refs).Error; err != nil {
		return nil, err
	}
	keys := make(map[string]bool, len(refs))
	for _, key := range refs {
		keys[key] = true
	}
	return keys, nil
}

func (r *Repository) MarkMarkingExported(ctx context.Context, id int64) error {
	return r.updateMarkingFile(ctx, id, map[string]any{"exported_at": time.Now()})
}

func (r *Repository) DeleteMarkingFile(ctx context.Context, id int64) error {
	result := r.db.WithContext(ctx).Exec(`DELETE FROM marking_files WHERE id = ?`, id)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

// MarkingDecisions — все решения: ключ field + "\x00" + source_key → значение (формат learned для marking.Parse).
func (r *Repository) MarkingDecisions(ctx context.Context) (map[string]string, error) {
	var rows []struct{ Field, SourceKey, Value string }
	if err := r.db.WithContext(ctx).Table("marking_decisions").Select("field, source_key, value").Scan(&rows).Error; err != nil {
		return nil, err
	}
	decisions := make(map[string]string, len(rows))
	for _, row := range rows {
		decisions[row.Field+"\x00"+row.SourceKey] = row.Value
	}
	return decisions, nil
}

// SaveMarkingDecision — запомнить решение (повторно по тому же полю и тексту — заменить значение).
func (r *Repository) SaveMarkingDecision(ctx context.Context, field, sourceKey, source, value string, userID int64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO marking_decisions (field, source_key, source, value, created_by) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (field, source_key) DO UPDATE SET source = EXCLUDED.source, value = EXCLUDED.value, updated_at = now()`,
		field, sourceKey, source, value, userID).Error
}

// DeleteMarkingDecision — забыть решение (нет такого — не ошибка).
func (r *Repository) DeleteMarkingDecision(ctx context.Context, field, sourceKey string) error {
	return r.db.WithContext(ctx).Exec(`DELETE FROM marking_decisions WHERE field = ? AND source_key = ?`, field, sourceKey).Error
}

// MarkingDecision — решение для страницы администратора; CreatedBy — имя (или email) автора, nil — автор удалён.
type MarkingDecision struct {
	Field     string    `json:"field"`
	Source    string    `json:"source"`
	Value     string    `json:"value"`
	CreatedBy *string   `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// ErrMarkingDecisionExists — решение для нового текста в этом поле уже есть: ничего не изменено.
var ErrMarkingDecisionExists = errors.New("marking decision already exists")

// ListMarkingDecisions — все решения, недавно изменённые сверху.
// ponytail: без постраничной выдачи — решений сотни, добавить limit/offset, когда станут тысячи.
func (r *Repository) ListMarkingDecisions(ctx context.Context) ([]MarkingDecision, error) {
	items := []MarkingDecision{}
	err := r.db.WithContext(ctx).Table("marking_decisions AS d").Joins("LEFT JOIN users u ON u.id = d.created_by").
		Select("d.field, d.source, d.value, COALESCE(NULLIF(u.name, ''), u.email) AS created_by, d.created_at, d.updated_at").
		Order("d.updated_at DESC, d.field, d.source_key").Scan(&items).Error
	return items, err
}

// UpdateMarkingDecision — изменить текст и значение решения (field, oldKey); автор и дата создания прежние. Нет решения —
// ErrNotFound; ключ меняется, а решение (field, sourceKey) уже есть — ErrMarkingDecisionExists.
func (r *Repository) UpdateMarkingDecision(ctx context.Context, field, oldKey, sourceKey, source, value string) error {
	if oldKey == sourceKey {
		result := r.db.WithContext(ctx).Exec(`UPDATE marking_decisions SET source = ?, value = ?, updated_at = now() WHERE field = ? AND source_key = ?`,
			source, value, field, oldKey)
		if result.Error == nil && result.RowsAffected == 0 {
			return ErrNotFound
		}
		return result.Error
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var old []struct {
			CreatedBy *int64
			CreatedAt time.Time
		}
		if err := tx.Raw(`DELETE FROM marking_decisions WHERE field = ? AND source_key = ? RETURNING created_by, created_at`, field, oldKey).Scan(&old).Error; err != nil {
			return err
		}
		if len(old) == 0 {
			return ErrNotFound
		}
		result := tx.Exec(`INSERT INTO marking_decisions (field, source_key, source, value, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (field, source_key) DO NOTHING`, field, sourceKey, source, value, old[0].CreatedBy, old[0].CreatedAt)
		if result.Error == nil && result.RowsAffected == 0 {
			return ErrMarkingDecisionExists
		}
		return result.Error
	})
}
