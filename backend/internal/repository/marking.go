package repository

// Маркировки: загруженные файлы (миграция 000074).

import (
	"context"
	"errors"
	"strings"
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
	ReturnedAt  *time.Time // вернули с модерации на доработку; NULL — не возвращали или отправлен снова (миграция 000082)
	SourceKey   string
	// Строк проверено программой и отпечатки строк на момент проверки (NULL — проверка до отпечатков или её не было).
	CheckedCount int
	CheckedRows  JSON `gorm:"type:jsonb"`
	// Строк отправлено на модерацию (sent_count > 0 — заказ на модерации, MarkMarkingSent), на обработке,
	// маркировки получены; последние два пока никто не пишет (миграция 000080).
	SentCount       int
	ProcessingCount int
	ReceivedCount   int
	CreatedBy       *int64
	CreatedAt       time.Time `gorm:"default:now()"`
	UpdatedAt       time.Time `gorm:"default:now()"`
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
	CheckedRows   int        `json:"checkedRows"`
	Sent          int        `json:"sent"`
	Processing    int        `json:"processing"`
	Received      int        `json:"received"`
	ExportedAt    *time.Time `json:"exportedAt"`
	ReturnedAt    *time.Time `json:"returnedAt"`
	HasSource     bool       `json:"hasSource"`
	CreatedBy     *int64     `json:"createdBy"`
	CreatedByName string     `json:"createdByName"`
	CreatedAt     time.Time  `json:"createdAt"`
}

func (r *Repository) CreateMarkingFile(ctx context.Context, file *MarkingFile) error {
	// checked_rows — NULL (не jsonb null): проверки ещё не было.
	return r.db.WithContext(ctx).Omit("checked_rows").Create(file).Error
}

// MarkingFiles — файлы сотрудника userID (withSent — и чужие, отправленные на модерацию: sent_count > 0); AllUsers
// (администратор) — файлы всех.
// ponytail: без постраничной выдачи — последние 1000 файлов, страница листает их сама по 25; серверная постраничная
// выдача — когда заказов станет больше 1000.
func (r *Repository) MarkingFiles(ctx context.Context, userID int64, withSent bool) ([]MarkingFileSummary, error) {
	items := []MarkingFileSummary{}
	query := r.db.WithContext(ctx).Table("marking_files AS f").Joins("LEFT JOIN users u ON u.id = f.created_by")
	switch {
	case userID == AllUsers:
	case withSent:
		query = query.Where("f.created_by = ? OR f.sent_count > 0", userID)
	default:
		query = query.Where("f.created_by = ?", userID)
	}
	err := query.
		Select(`f.id, f.name, f.sheet, f.row_count AS rows, f.ready_count AS ready, f.ask_count AS ask,
			f.checked_at IS NOT NULL AS checked, f.remark_count AS remarks, f.checked_count AS checked_rows,
			f.sent_count AS sent, f.processing_count AS processing, f.received_count AS received,
			f.exported_at, f.returned_at, f.source_key <> '' AS has_source, f.created_by,
			COALESCE(NULLIF(u.name, ''), u.email, '') AS created_by_name, f.created_at`).
		Order("f.created_at DESC, f.id DESC").Limit(1000).Scan(&items).Error
	return items, err
}

// MarkingFileAccess — кто загрузил файл и отправлен ли он на модерацию (sent_count > 0); файла нет или загрузивший
// неизвестен (created_by NULL) — ErrNotFound.
func (r *Repository) MarkingFileAccess(ctx context.Context, id int64) (int64, bool, error) {
	var files []MarkingFile
	if err := r.db.WithContext(ctx).Model(&MarkingFile{}).Select("created_by, sent_count").Where("id = ?", id).Find(&files).Error; err != nil {
		return 0, false, err
	}
	if len(files) == 0 || files[0].CreatedBy == nil {
		return 0, false, ErrNotFound
	}
	return *files[0].CreatedBy, files[0].SentCount > 0, nil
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

// MarkingFileCheckState — состояние проверки файла без таблицы: checked_at, checked_rows, remarks; нет — ErrNotFound.
func (r *Repository) MarkingFileCheckState(ctx context.Context, id int64) (MarkingFile, error) {
	var file MarkingFile
	err := r.db.WithContext(ctx).Model(&MarkingFile{}).Select("checked_at, checked_rows, remarks").Where("id = ?", id).Take(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return file, ErrNotFound
	}
	return file, err
}

func (r *Repository) SetMarkingFileSource(ctx context.Context, id int64, key string) error {
	return r.updateMarkingFile(ctx, id, map[string]any{"source_key": key})
}

var (
	// ErrMarkingSheetChanged — лист записи уже не тот, к которому относятся сохраняемые данные: ничего не записано.
	ErrMarkingSheetChanged = errors.New("marking file sheet changed")
	// ErrMarkingTableNotEmpty — пустая таблица поверх непустой: ничего не записано.
	ErrMarkingTableNotEmpty = errors.New("marking file table is not empty")
	// ErrMarkingChanged — заказ изменился после чтения (updated_at другой): отметка об отправке не записана.
	ErrMarkingChanged = errors.New("marking file changed")
	// ErrMarkingSent — заказ отправлен на модерацию, а сохраняет клиент: ничего не записано.
	ErrMarkingSent = errors.New("marking file sent for moderation")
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
// только поверх пустой (иначе ErrMarkingTableNotEmpty); unsent (сохраняет клиент) — только если заказ не отправлен на
// модерацию (иначе ErrMarkingSent). Условия — в самом UPDATE. withRemarks — ещё и неразобранные замечания с их числом.
func (r *Repository) SaveMarkingTable(ctx context.Context, file *MarkingFile, withRemarks, unsent bool) error {
	values := map[string]any{"table_rows": file.TableRows, "row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"checked_count": file.CheckedCount}
	if withRemarks {
		values["remarks"], values["remark_count"] = file.Remarks, file.RemarkCount
	}
	var where []string
	otherwise := ErrMarkingSheetChanged
	if unsent {
		where, otherwise = append(where, "sent_count = 0"), ErrMarkingSent
	}
	// Пустая таблица — причиной первой: отправленный заказ всегда непустой (Submit требует строк), так что незаписанная
	// пустая таблица — всегда «поверх непустой».
	if file.RowCount == 0 {
		where, otherwise = append([]string{"row_count = 0"}, where...), ErrMarkingTableNotEmpty
	}
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, strings.Join(where, " AND "), values, otherwise)
}

// ReplaceMarkingSheet — таблица, разобранная заново по другому листу: проверка, счётчики этапов и отметка о выгрузке
// сбрасываются.
func (r *Repository) ReplaceMarkingSheet(ctx context.Context, file *MarkingFile) error {
	return r.updateMarkingFile(ctx, file.ID, map[string]any{
		"sheets": file.Sheets, "sheet": file.Sheet, "table_rows": file.TableRows,
		"row_count": file.RowCount, "ready_count": file.ReadyCount, "ask_count": file.AskCount,
		"remarks": JSON("[]"), "remark_count": 0, "check_count": 0, "check_ai": JSON("{}"),
		"checked_at": nil, "exported_at": nil, "checked_count": 0, "checked_rows": nil,
		"sent_count": 0, "processing_count": 0, "received_count": 0,
	})
}

// SaveMarkingCheck — итог проверки: замечания, их число, сколько сочетаний проверено, итог ИИ, отпечатки строк и
// сколько строк проверено; время — сейчас.
// Только если лист записи — file.Sheet (проверяли его строки), иначе ErrMarkingSheetChanged.
func (r *Repository) SaveMarkingCheck(ctx context.Context, file *MarkingFile) error {
	return r.updateMarkingFileOnSheet(ctx, file.ID, file.Sheet, "", map[string]any{
		"remarks": file.Remarks, "remark_count": file.RemarkCount, "check_count": file.CheckCount, "check_ai": file.CheckAI,
		"checked_rows": file.CheckedRows, "checked_count": file.CheckedCount, "checked_at": time.Now(),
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

// MarkMarkingSent — заказ отправлен на модерацию (sent_count = row_count, пометки о возврате нет), только если он не
// менялся с чтения: updated_at — прочитанное из БД значение (условие в самом UPDATE; каждая запись таблицы, замечаний
// и проверки ставит updated_at). Не записано — ErrMarkingChanged (в том числе если файла уже нет).
func (r *Repository) MarkMarkingSent(ctx context.Context, id int64, updatedAt time.Time) error {
	result := r.db.WithContext(ctx).Model(&MarkingFile{}).Where("id = ? AND updated_at = ?", id, updatedAt).
		Updates(map[string]any{"sent_count": gorm.Expr("row_count"), "returned_at": nil, "updated_at": time.Now()})
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrMarkingChanged
	}
	return result.Error
}

// MarkMarkingReturned — заказ возвращён с модерации на доработку (sent_count = 0, returned_at — сейчас); файла нет —
// ErrNotFound.
func (r *Repository) MarkMarkingReturned(ctx context.Context, id int64) error {
	return r.updateMarkingFile(ctx, id, map[string]any{"sent_count": 0, "returned_at": time.Now()})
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
