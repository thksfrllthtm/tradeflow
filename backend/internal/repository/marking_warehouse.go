package repository

// Склад маркировок администратора (миграция 000112): списания кодов и снимки удалённых заказов. Сами удалённые коды
// складывает в архив (marking_written_codes) триггер marking_codes_archive.

import (
	"encoding/json"
	"fmt"

	"gorm.io/gorm"
)

// Причины списания (marking_writeoffs.reason).
const (
	MarkingWriteoffEdit    = "edit"    // правка строки по просьбе владельца заказа
	MarkingWriteoffStage   = "stage"   // сотрудник сменил статус строки
	MarkingWriteoffDeleted = "deleted" // заказ удалён
)

// MarkingWriteoff — списание кодов: у строки SourceRow (RowNo — порядковый номер на странице заказа, RowBefore — строка до
// списания) или, когда все три пусты, у всего заказа. ByID — кто списал (0 — неизвестен); Ours — за счёт компании, иначе
// платит клиент.
type MarkingWriteoff struct {
	FileID    int64
	SourceRow *int
	RowNo     *int
	RowBefore JSON
	Reason    string
	ByID      int64
	Ours      bool
}

// markingOrderImporterID, markingOrderImporterName — импортёр заказа (к marking_files AS f с markingPeopleJoins), как
// marking.importerOf: взявший заказ, а без него — автор, если он импортёр; нет — NULL и "".
var (
	markingOrderImporterID   = `CASE WHEN f.assignee_id IS NOT NULL THEN a.id WHEN u.role = '` + RoleImporter + `' THEN u.id END`
	markingOrderImporterName = `CASE WHEN f.assignee_id IS NOT NULL THEN COALESCE(` + markingImporterName("a") + `, '')
		WHEN u.role = '` + RoleImporter + `' THEN COALESCE(` + markingImporterName("u") + `, '') ELSE '' END`
)

// insertMarkingWriteoffs — записи списаний events в tx, ещё без кодов (bindMarkingWrittenCodes), одним запросом; их id — не по
// порядку events. Имена и клиент — из заказа; заказа нет — списания нет.
func insertMarkingWriteoffs(tx *gorm.DB, events []MarkingWriteoff) ([]int64, error) {
	if len(events) == 0 {
		return nil, nil
	}
	type record struct {
		FileID    int64           `json:"file_id"`
		SourceRow *int            `json:"source_row"`
		RowNo     *int            `json:"row_no"`
		RowBefore json.RawMessage `json:"row_before"` // JSON — []byte: сам записался бы строкой base64
		Reason    string          `json:"reason"`
		ByID      int64           `json:"by_id"`
		Ours      bool            `json:"ours"`
	}
	records := make([]record, len(events))
	for i, e := range events {
		records[i] = record{e.FileID, e.SourceRow, e.RowNo, json.RawMessage(e.RowBefore), e.Reason, e.ByID, e.Ours}
		if len(e.RowBefore) == 0 {
			records[i].RowBefore = nil // null, а он в столбце — NULL
		}
	}
	data, err := json.Marshal(records)
	if err != nil {
		return nil, fmt.Errorf("encode marking writeoffs: %w", err)
	}
	var ids []int64
	err = tx.Raw(`INSERT INTO marking_writeoffs (file_id, file_name, client_id, client_name, importer_id, importer_name,
			source_row, row_no, row_before, reason, by_id, by_name, ours)
		SELECT f.id, f.name, cl.id, `+markingClientName+`, `+markingOrderImporterID+`, `+markingOrderImporterName+`,
			e.source_row, e.row_no, e.row_before, e.reason, b.id, COALESCE(`+markingImporterName("b")+`, ''), e.ours
		FROM jsonb_to_recordset(CAST(? AS jsonb)) AS e(file_id bigint, source_row int, row_no int, row_before jsonb, reason text, by_id bigint, ours boolean)
			JOIN marking_files f ON f.id = e.file_id `+markingPeopleJoins+` LEFT JOIN users b ON b.id = e.by_id
		RETURNING id`, string(data)).Scan(&ids).Error
	if err != nil {
		return nil, fmt.Errorf("insert marking writeoffs: %w", err)
	}
	return ids, nil
}

// bindMarkingWrittenCodes — привязать к списаниям ids коды их строк, а у списания заказа — все остальные его коды, и записать
// их число; списание без кодов удаляется. Берутся только коды, удалённые этой же транзакцией (время в архиве — её начало):
// лежащие без списания с прежних времён остаются «причина не записана», а не уходят чужому плательщику. Число запросов от
// числа списаний не зависит.
func bindMarkingWrittenCodes(tx *gorm.DB, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	const bind = `UPDATE marking_written_codes c SET writeoff_id = w.id FROM marking_writeoffs w
		WHERE w.id IN ? AND c.writeoff_id IS NULL AND c.written_at = now() AND c.file_id = w.file_id AND `
	for _, step := range []struct {
		sql  string
		args []any
	}{
		// Только что записанных строк статистика таблиц не видит: база ждёт одну и перебирает «каждый код × каждое списание»
		// (5000 строк по 10 кодов — 49 с). Без вложенных циклов остаётся соединение по хешу — меньше секунды. Поэтому же
		// списания строк и заказа — порознь: с OR в условии хеша по строке нет.
		{`SET LOCAL enable_nestloop = off`, nil},
		{bind + `c.source_row = w.source_row`, []any{ids}},
		{bind + `w.source_row IS NULL`, []any{ids}},
		{`SET LOCAL enable_nestloop = DEFAULT`, nil},
		{`UPDATE marking_writeoffs w SET code_count = (SELECT count(*) FROM marking_written_codes c WHERE c.writeoff_id = w.id) WHERE w.id IN ?`, []any{ids}},
		{`DELETE FROM marking_writeoffs WHERE id IN ? AND code_count = 0`, []any{ids}},
	} {
		if err := tx.Exec(step.sql, step.args...).Error; err != nil {
			return fmt.Errorf("bind written marking codes: %w", err)
		}
	}
	return nil
}

// insertMarkingDeletedFile — снимок заказа id перед удалением: кто удаляет — actor (0 — неизвестен), writeoffID — списание его
// кодов. Заказа нет — ничего.
func insertMarkingDeletedFile(tx *gorm.DB, id, actor, writeoffID int64) error {
	err := tx.Exec(`INSERT INTO marking_deleted_files (file_id, name, sheet, client_id, client_name, importer_id, importer_name, author_name,
			file_created_at, sent_at, row_count, code_count, stage, table_rows, writeoff_id, deleted_by, deleted_by_name)
		SELECT f.id, f.name, f.sheet, cl.id, `+markingClientName+`, `+markingOrderImporterID+`, `+markingOrderImporterName+`, COALESCE(`+markingImporterName("u")+`, ''),
			f.created_at, f.sent_at, f.row_count, (SELECT count(*) FROM marking_codes c WHERE c.file_id = f.id),
			CASE WHEN f.received_count > 0 THEN 'received' WHEN f.sent_count > 0 OR f.processing_count > 0 THEN 'moderation' ELSE 'draft' END,
			f.table_rows, CAST(? AS bigint), b.id, COALESCE(`+markingImporterName("b")+`, '')
		FROM marking_files f `+markingPeopleJoins+` LEFT JOIN users b ON b.id = ? WHERE f.id = ?`, writeoffID, actor, id).Error
	if err != nil {
		return fmt.Errorf("snapshot deleted marking file: %w", err)
	}
	return nil
}
