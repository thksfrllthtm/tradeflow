package repository

// Регистрация товаров в НКТ (миграция 000069_nct_registration): партии-инвойсы, строки-заявки, история
// статусов, справочники НКТ и запомненные пары «наименование + ТН ВЭД → ОКТРУ».

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"gorm.io/gorm"
)

type NCTBatch struct {
	ID            int64 `gorm:"primaryKey"`
	Name          string
	Company       string
	InvoiceNumber string
	// Shoes — партия обуви (отметка при загрузке инвойса): строка без GTIN в НКТ не отправляется.
	Shoes     bool
	CreatedBy *int64
	CreatedAt time.Time `gorm:"default:now()"`
	// CreatedByName — имя (или email) загрузившего; только чтение (NCTBatch), в таблице колонки нет.
	CreatedByName string `gorm:"->;-:migration"`
}

func (NCTBatch) TableName() string { return "nct_batches" }

type NCTRow struct {
	ID              int64 `gorm:"primaryKey"`
	BatchID         int64
	SourceRow       int
	Source          JSON   `gorm:"type:jsonb"`
	Fields          JSON   `gorm:"type:jsonb"`
	OKTRUCandidates JSON   `gorm:"column:oktru_candidates;type:jsonb"`
	OKTRUState      string `gorm:"column:oktru_state;default:pending"`
	OKTRUConfirmed  bool   `gorm:"column:oktru_confirmed"`
	RequestID       *int64
	Status          string `gorm:"default:draft"`
	NTIN            string `gorm:"column:ntin"`
	ProductURL      string
	StatusDetail    JSON `gorm:"type:jsonb"`
	Duplicates      JSON `gorm:"type:jsonb"`
	Error           string
	UpdatedAt       time.Time `gorm:"default:now()"`
}

func (NCTRow) TableName() string { return "nct_rows" }

type NCTStatusHistory struct {
	ID        int64     `gorm:"primaryKey" json:"-"`
	RowID     int64     `json:"rowId"`
	Status    string    `json:"status"`
	Comment   string    `json:"comment"`
	CreatedAt time.Time `gorm:"default:now()" json:"createdAt"`
}

func (NCTStatusHistory) TableName() string { return "nct_status_history" }

type NCTDictionaryItem struct {
	Dictionary string `json:"-"`
	Code       string `json:"code"`
	NameRu     string `json:"name"`
	NameKk     string `json:"-"`
}

func (NCTDictionaryItem) TableName() string { return "nct_dictionary_items" }

type NCTBatchSummary struct {
	ID            int64     `json:"id"`
	Name          string    `json:"name"`
	Company       string    `json:"company"`
	InvoiceNumber string    `json:"invoiceNumber"`
	CreatedByName string    `json:"createdByName"`
	CreatedAt     time.Time `json:"createdAt"`
	Rows          int64     `json:"rows"`
	Sent          int64     `json:"sent"`
	Completed     int64     `json:"completed"`
	// Confirmed — строк с подтверждённым ОКТРУ; Attention — ждут действия сотрудника (замечания, отказ без
	// NTIN, ошибка отправки).
	Confirmed int64 `json:"confirmed"`
	Attention int64 `json:"attention"`
	// Pending — строк, для которых ОКТРУ ещё подбирается; Waiting — строк, где ждём подбор ОКТРУ или НКТ
	// (создание, модерация, публикация; застрявшие с ошибкой не ждут — их сбрасывает сотрудник).
	Pending int64 `json:"pending"`
	Waiting int64 `json:"waiting"`
}

// NCTEditableStatuses — статусы, в которых поля строки можно править (НКТ принимает PUT в new,
// underRevision, cancelled; draft — ещё не отправлялась).
var NCTEditableStatuses = []string{"draft", "new", "underRevision", "cancelled"}

func (r *Repository) CreateNCTBatch(ctx context.Context, batch *NCTBatch, rows []NCTRow) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(batch).Error; err != nil {
			return err
		}
		for i := range rows {
			rows[i].BatchID = batch.ID
		}
		return tx.CreateInBatches(&rows, 500).Error
	})
}

// ponytail: без постраничной выдачи — последние 200 партий; добавить offset, когда их станет больше.
func (r *Repository) NCTBatches(ctx context.Context) ([]NCTBatchSummary, error) {
	items := []NCTBatchSummary{}
	err := r.db.WithContext(ctx).Table("nct_batches AS b").
		Joins("LEFT JOIN users u ON u.id = b.created_by").
		Joins("LEFT JOIN nct_rows s ON s.batch_id = b.id").
		Select(`b.id, b.name, b.company, b.invoice_number, b.created_at, COALESCE(NULLIF(u.name, ''), u.email, '') AS created_by_name,
			count(s.id) AS rows, count(s.request_id) AS sent,
			count(s.id) FILTER (WHERE s.ntin <> '') AS completed,
			count(s.id) FILTER (WHERE s.oktru_confirmed) AS confirmed,
			count(s.id) FILTER (WHERE s.oktru_state = 'pending') AS pending,
			count(s.id) FILTER (WHERE s.oktru_state = 'pending' OR (s.error = '' AND s.status IN ('creating', 'onModeration', 'accepted', 'readyToPublish'))) AS waiting,
			count(s.id) FILTER (WHERE s.ntin = '' AND (s.status IN ('underRevision', 'rejected', 'cancelled') OR s.error <> '')) AS attention`).
		Group("b.id, u.id").Order("b.created_at DESC").Limit(200).Scan(&items).Error
	return items, err
}

func (r *Repository) NCTBatch(ctx context.Context, id int64) (NCTBatch, error) {
	var batch NCTBatch
	err := r.db.WithContext(ctx).Table("nct_batches AS b").Joins("LEFT JOIN users u ON u.id = b.created_by").
		Select("b.*, COALESCE(NULLIF(u.name, ''), u.email, '') AS created_by_name").Where("b.id = ?", id).Take(&batch).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return batch, ErrNotFound
	}
	return batch, err
}

// DeleteNCTBatch удаляет партию со строками и историей. sent=false — только если ни одна строка не отправлена в НКТ
// (иначе теряются id заявок и NTIN); sent=true — любую (администратор): заявки и карточки в НКТ остаются.
func (r *Repository) DeleteNCTBatch(ctx context.Context, id int64, sent bool) (bool, error) {
	query, args := `DELETE FROM nct_batches WHERE id = ?`, []any{id}
	if !sent {
		query += ` AND NOT EXISTS (SELECT 1 FROM nct_rows WHERE batch_id = ? AND (request_id IS NOT NULL OR status = 'creating'))`
		args = append(args, id)
	}
	result := r.db.WithContext(ctx).Exec(query, args...)
	return result.RowsAffected > 0, result.Error
}

// NCTInvoiceNumberTaken — есть ли уже партия с таким названием (без учёта регистра). У партий, загруженных до
// появления названия инвойса, названием служит имя файла — в списке показано оно.
func (r *Repository) NCTInvoiceNumberTaken(ctx context.Context, invoiceNumber string) (bool, error) {
	var taken bool
	err := r.db.WithContext(ctx).Raw(`SELECT EXISTS (SELECT 1 FROM nct_batches WHERE lower(COALESCE(NULLIF(invoice_number, ''), name)) = lower(?))`, invoiceNumber).Scan(&taken).Error
	return taken, err
}

func (r *Repository) NCTRows(ctx context.Context, batchID int64) ([]NCTRow, error) {
	rows := []NCTRow{}
	return rows, r.db.WithContext(ctx).Where("batch_id = ?", batchID).Order("source_row").Find(&rows).Error
}

func (r *Repository) NCTRow(ctx context.Context, id int64) (NCTRow, error) {
	var row NCTRow
	err := r.db.WithContext(ctx).First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, ErrNotFound
	}
	return row, err
}

func (r *Repository) NCTHistory(ctx context.Context, batchID int64) ([]NCTStatusHistory, error) {
	items := []NCTStatusHistory{}
	err := r.db.WithContext(ctx).Table("nct_status_history AS h").Select("h.*").
		Joins("JOIN nct_rows s ON s.id = h.row_id").Where("s.batch_id = ?", batchID).
		Order("h.created_at, h.id").Scan(&items).Error
	return items, err
}

// UpdateNCTRowFields — правка полей строки; false — строка в статусе, где править нельзя. Прежняя ошибка отправки
// стирается: она про старые поля, а с ней строка не попадает в «Готовы к отправке».
func (r *Repository) UpdateNCTRowFields(ctx context.Context, id int64, fields JSON, confirmed bool) (bool, error) {
	result := r.db.WithContext(ctx).Model(&NCTRow{}).Where("id = ? AND status IN ?", id, NCTEditableStatuses).
		Updates(map[string]any{"fields": fields, "oktru_confirmed": confirmed, "error": "", "updated_at": time.Now()})
	return result.RowsAffected > 0, result.Error
}

// SetNCTRowsFields — одни и те же поля (set — код атрибута → значение) одним UPDATE в строках партии batchID, которые
// можно править и где хоть одно значение другое; ids пусто — все строки партии, id из чужой партии не меняются.
// Подтверждение ОКТРУ остаётся, прежняя ошибка отправки стирается (как в UpdateNCTRowFields). Возвращает число строк.
func (r *Repository) SetNCTRowsFields(ctx context.Context, batchID int64, ids []int64, set JSON) (int64, error) {
	query := r.db.WithContext(ctx).Model(&NCTRow{}).Where("batch_id = ? AND status IN ? AND NOT fields @> ?::jsonb", batchID, NCTEditableStatuses, set)
	if len(ids) > 0 {
		query = query.Where("id IN ?", ids)
	}
	result := query.Updates(map[string]any{"fields": gorm.Expr("fields || ?::jsonb", set), "error": "", "updated_at": time.Now()})
	return result.RowsAffected, result.Error
}

// SaveNCTOKTRU — итог подбора ОКТРУ; поля не трогаются, если строку успели отправить.
func (r *Repository) SaveNCTOKTRU(ctx context.Context, id int64, candidates, fields JSON, confirmed bool, state string) error {
	return r.db.WithContext(ctx).Model(&NCTRow{}).Where("id = ? AND status = 'draft'", id).
		Updates(map[string]any{"oktru_candidates": candidates, "fields": fields, "oktru_confirmed": confirmed, "oktru_state": state}).Error
}

func (r *Repository) NCTRowsPendingOKTRU(ctx context.Context) ([]NCTRow, error) {
	rows := []NCTRow{}
	return rows, r.db.WithContext(ctx).Where("oktru_state = 'pending'").Order("batch_id, source_row").Find(&rows).Error
}

// ClaimNCTRow ставит строке статус creating перед созданием заявки. false — заявка уже есть или
// создаётся (повторный запуск, двойное нажатие): вторую заявку не создаём.
func (r *Repository) ClaimNCTRow(ctx context.Context, id int64) (bool, error) {
	result := r.db.WithContext(ctx).Exec(`UPDATE nct_rows SET status = 'creating', error = '', updated_at = now()
		WHERE id = ? AND request_id IS NULL AND status = 'draft'`, id)
	return result.RowsAffected > 0, result.Error
}

// ReleaseNCTRow возвращает строку из creating в draft: НКТ точно не создал заявку (или сотрудник
// проверил портал и сбросил вручную).
func (r *Repository) ReleaseNCTRow(ctx context.Context, id int64, message string) (bool, error) {
	result := r.db.WithContext(ctx).Exec(`UPDATE nct_rows SET status = 'draft', error = ?, updated_at = now()
		WHERE id = ? AND request_id IS NULL AND status = 'creating'`, message, id)
	return result.RowsAffected > 0, result.Error
}

// RecreateNCTRow — отклонённая заявка без NTIN: строка снова черновик без заявки (поля и подтверждение ОКТРУ — как
// были), номер прежней заявки — в истории. false — строка не в этом состоянии (её уже изменили).
func (r *Repository) RecreateNCTRow(ctx context.Context, id int64) (bool, error) {
	updated := false
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var previous *int64
		result := tx.Raw(`WITH old AS (
				SELECT id, request_id FROM nct_rows
				WHERE id = ? AND status = 'rejected' AND ntin = '' AND request_id IS NOT NULL FOR UPDATE
			)
			UPDATE nct_rows SET status = 'draft', request_id = NULL, error = '', status_detail = '{}',
				duplicates = '[]', updated_at = now()
			FROM old WHERE nct_rows.id = old.id
			RETURNING old.request_id`, id).Scan(&previous)
		if result.Error != nil || previous == nil {
			return result.Error
		}
		updated = true
		return tx.Create(&NCTStatusHistory{RowID: id, Status: "draft", Comment: fmt.Sprintf("Создать заново: прежняя заявка %d отклонена", *previous)}).Error
	})
	return updated, err
}

// DetachNCTRequest — заявку удалили в НКТ: строка снова черновик без заявки (поля остаются — поправить и отправить новой).
// Только если у строки всё ещё эта заявка.
func (r *Repository) DetachNCTRequest(ctx context.Context, id, requestID int64) (bool, error) {
	updated := false
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Exec(`UPDATE nct_rows SET status = 'draft', request_id = NULL, error = '', status_detail = '{}', duplicates = '[]',
			updated_at = now() WHERE id = ? AND request_id = ?`, id, requestID)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		updated = true
		return tx.Create(&NCTStatusHistory{RowID: id, Status: "draft", Comment: fmt.Sprintf("Заявка %d удалена в НКТ", requestID)}).Error
	})
	return updated, err
}

func (r *Repository) SaveNCTRequestID(ctx context.Context, id, requestID int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`UPDATE nct_rows SET request_id = ?, status = 'new', error = '', updated_at = now() WHERE id = ?`, requestID, id).Error; err != nil {
			return err
		}
		return tx.Create(&NCTStatusHistory{RowID: id, Status: "new", Comment: fmt.Sprintf("Создана заявка %d", requestID)}).Error
	})
}

func (r *Repository) SetNCTRowError(ctx context.Context, id int64, message string) error {
	return r.db.WithContext(ctx).Exec(`UPDATE nct_rows SET error = ?, updated_at = now() WHERE id = ?`, message, id).Error
}

// SaveNCTRowState — статус, NTIN, ссылка, замечания, похожие карточки и ошибка; смена статуса пишется в историю.
func (r *Repository) SaveNCTRowState(ctx context.Context, row NCTRow, comment string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var previous string
		if err := tx.Raw(`SELECT status FROM nct_rows WHERE id = ? FOR UPDATE`, row.ID).Scan(&previous).Error; err != nil {
			return err
		}
		if err := tx.Model(&NCTRow{}).Where("id = ?", row.ID).Updates(map[string]any{
			"status": row.Status, "ntin": row.NTIN, "product_url": row.ProductURL, "status_detail": row.StatusDetail,
			"duplicates": row.Duplicates, "error": row.Error, "updated_at": time.Now(),
		}).Error; err != nil {
			return err
		}
		if previous == row.Status {
			return nil
		}
		return tx.Create(&NCTStatusHistory{RowID: row.ID, Status: row.Status, Comment: comment}).Error
	})
}

// NCTEditableRows — строки всех партий, которые ещё можно править (NCTEditableStatuses).
func (r *Repository) NCTEditableRows(ctx context.Context) ([]NCTRow, error) {
	rows := []NCTRow{}
	return rows, r.db.WithContext(ctx).Where("status IN ?", NCTEditableStatuses).Order("id").Find(&rows).Error
}

func (r *Repository) NCTRowsWithStatus(ctx context.Context, statuses []string) ([]NCTRow, error) {
	rows := []NCTRow{}
	return rows, r.db.WithContext(ctx).Where("request_id IS NOT NULL AND status IN ?", statuses).Order("id").Find(&rows).Error
}

// ReplaceNCTDictionary заменяет справочник целиком.
func (r *Repository) ReplaceNCTDictionary(ctx context.Context, dictionary string, items []NCTDictionaryItem) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("dictionary = ?", dictionary).Delete(&NCTDictionaryItem{}).Error; err != nil {
			return err
		}
		for i := range items {
			items[i].Dictionary = dictionary
		}
		return tx.CreateInBatches(&items, 1000).Error
	})
}

func (r *Repository) NCTDictionaryCounts(ctx context.Context) (map[string]int64, error) {
	var rows []struct {
		Dictionary string
		Count      int64
	}
	err := r.db.WithContext(ctx).Model(&NCTDictionaryItem{}).Select("dictionary, count(*) AS count").Group("dictionary").Scan(&rows).Error
	counts := map[string]int64{"oktru": 0, "country": 0, "measure_unit": 0}
	for _, row := range rows {
		counts[row.Dictionary] = row.Count
	}
	return counts, err
}

// NCTDictionaryLookup — элемент справочника по коду или названию (без учёта регистра).
func (r *Repository) NCTDictionaryLookup(ctx context.Context, dictionary, value string) (NCTDictionaryItem, error) {
	var items []NCTDictionaryItem
	value = strings.TrimSpace(value)
	err := r.db.WithContext(ctx).Where("dictionary = ? AND (code = ? OR lower(name_ru) = lower(?))", dictionary, value, value).
		Order(gorm.Expr("code = ? DESC", value)).Order("code").Limit(1).Find(&items).Error
	if err != nil {
		return NCTDictionaryItem{}, err
	}
	if len(items) == 0 {
		return NCTDictionaryItem{}, ErrNotFound
	}
	return items[0], nil
}

func (r *Repository) NCTDictionaryItems(ctx context.Context, dictionary string, codes []string) ([]NCTDictionaryItem, error) {
	items := []NCTDictionaryItem{}
	return items, r.db.WithContext(ctx).Where("dictionary = ? AND code IN ?", dictionary, codes).Find(&items).Error
}

// SearchOKTRU — категории, где встречается больше всего слов (по основе слова); при равенстве — короче название.
// head — начало главного слова («тал» для «Таль»): если задано, название должно содержать слово с этого
// начала; иначе — хотя бы одно из слов.
func (r *Repository) SearchOKTRU(ctx context.Context, head string, words []string, limit int) ([]NCTDictionaryItem, error) {
	items := []NCTDictionaryItem{}
	if len(words) == 0 && head == "" {
		return items, nil
	}
	score, matches := []string{"0"}, []string{}
	args := []any{}
	for _, word := range words {
		score = append(score, "CASE WHEN name_ru ILIKE ? THEN 1 ELSE 0 END")
		args = append(args, "%"+escapeLike(SearchStem(strings.ToLower(word)))+"%")
	}
	if head != "" {
		// Название, которое начинается с главного слова («Сверла», «Тали ручные»), — выше.
		score = append(score, "CASE WHEN name_ru ~* ? THEN 2 ELSE 0 END")
		args = append(args, `^`+regexp.QuoteMeta(head))
		matches = append(matches, "name_ru ~* ?")
		args = append(args, `\m`+regexp.QuoteMeta(head))
	} else {
		for _, word := range words {
			matches = append(matches, "name_ru ILIKE ?")
			args = append(args, "%"+escapeLike(SearchStem(strings.ToLower(word)))+"%")
		}
	}
	err := r.db.WithContext(ctx).Raw(`SELECT code, name_ru FROM (
			SELECT code, name_ru, (`+strings.Join(score, " + ")+`) AS score FROM nct_dictionary_items
			WHERE dictionary = 'oktru' AND (`+strings.Join(matches, " OR ")+`)
		) s ORDER BY score DESC, length(name_ru) LIMIT ?`, append(args, limit)...).Scan(&items).Error
	return items, err
}

// NCTDictionaryUnique — справочник по алфавиту, одно название — один код (в единицах НКТ есть одинаковые
// названия с разными кодами: берётся меньший — тот же, что даёт NCTDictionaryLookup по названию).
func (r *Repository) NCTDictionaryUnique(ctx context.Context, dictionary string) ([]NCTDictionaryItem, error) {
	items := []NCTDictionaryItem{}
	return items, r.db.WithContext(ctx).Raw(`SELECT DISTINCT ON (name_ru) code, name_ru FROM nct_dictionary_items
		WHERE dictionary = ? ORDER BY name_ru, code`, dictionary).Scan(&items).Error
}

// SearchOKTRUCode — категории, код которых начинается с prefix («1068-0003»).
func (r *Repository) SearchOKTRUCode(ctx context.Context, prefix string, limit int) ([]NCTDictionaryItem, error) {
	items := []NCTDictionaryItem{}
	return items, r.db.WithContext(ctx).Where("dictionary = 'oktru' AND code LIKE ?", escapeLike(prefix)+"%").
		Order("code").Limit(limit).Find(&items).Error
}

func (r *Repository) NCTOKTRUChoice(ctx context.Context, nameKey, tnved string) (string, error) {
	var codes []string
	err := r.db.WithContext(ctx).Table("nct_oktru_choices").Where("name_key = ? AND tnved = ?", nameKey, tnved).Limit(1).Pluck("oktru", &codes).Error
	if err != nil || len(codes) == 0 {
		return "", err
	}
	return codes[0], nil
}

// NCTOKTRUByTNVED — ОКТРУ, которые раньше выбирали для этого кода ТН ВЭД (другие наименования).
func (r *Repository) NCTOKTRUByTNVED(ctx context.Context, tnved string) ([]string, error) {
	codes := []string{}
	err := r.db.WithContext(ctx).Table("nct_oktru_choices").Where("tnved = ?", tnved).
		Group("oktru").Order("max(updated_at) DESC").Limit(5).Pluck("oktru", &codes).Error
	return codes, err
}

func (r *Repository) SaveNCTOKTRUChoice(ctx context.Context, nameKey, tnved, oktru string, userID int64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO nct_oktru_choices (name_key, tnved, oktru, created_by) VALUES (?, ?, ?, ?)
		ON CONFLICT (name_key, tnved) DO UPDATE SET oktru = EXCLUDED.oktru, created_by = EXCLUDED.created_by, updated_at = now()`,
		nameKey, tnved, oktru, userID).Error
}
