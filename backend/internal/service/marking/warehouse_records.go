package marking

// Склад маркировок: списанные коды, удалённые заказы, отказы и недостачи, путь кода.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// warehouseRecordsRepository — запросы этой части склада.
type warehouseRecordsRepository interface {
	MarkingWriteoffs(ctx context.Context, from, to time.Time) ([]repository.MarkingWriteoffRecord, error)
	SetMarkingWriteoffOurs(ctx context.Context, id int64, ours bool) error
	MarkingWriteoffCodes(ctx context.Context, id int64) (string, []repository.MarkingWrittenCode, error)
	MarkingDeletedFiles(ctx context.Context, from, to time.Time) ([]repository.MarkingDeletedFile, error)
	MarkingDeletedFile(ctx context.Context, id int64) (repository.MarkingDeletedFile, error)
	MarkingRefusedBills(ctx context.Context, from, to time.Time) ([]repository.MarkingRefusedBill, error)
	MarkingBillRowsAfter(ctx context.Context, kind string, after time.Time, files []int64) ([]repository.MarkingBillRow, error)
	MarkingCodeTrail(ctx context.Context, code string) (repository.MarkingCodeTrail, error)
}

// WarehouseWriteoff — списание. ID 0 — коды архива, списание которых не записалось (reason unknown). SourceRow 0 — весь заказ:
// DeletedID — его снимок, RowsCount — сколько в нём было строк.
type WarehouseWriteoff struct {
	ID        int64                `json:"id"`
	At        time.Time            `json:"at"`
	FileID    int64                `json:"fileId"`
	FileName  string               `json:"fileName"`
	DeletedID int64                `json:"deletedId"`
	Client    string               `json:"client"`
	SourceRow int                  `json:"sourceRow"`
	RowNo     int                  `json:"rowNo"`
	Title     string               `json:"title"`
	RowsCount int                  `json:"rowsCount"`
	Reason    string               `json:"reason"`
	By        string               `json:"by"`
	Codes     int                  `json:"codes"`
	Ours      bool                 `json:"ours"`
	IssuedAt  *time.Time           `json:"issuedAt"`
	Fields    []WarehouseFieldDiff `json:"fields"`
	Instead   WarehouseInstead     `json:"instead"`
}

// WarehouseFieldDiff — поле сайта списанной строки: до списания и сейчас.
type WarehouseFieldDiff struct {
	Label   string `json:"label"`
	Before  string `json:"before"`
	After   string `json:"after"`
	Changed bool   `json:"changed"`
}

// WarehouseInstead — что со списанной строкой сейчас: State — issued (снова есть коды: Codes, первый выдан At), moderation
// (ждёт решения импортёра), open (открыта владельцу для правки), none (отклонена или кодов не ждёт), gone (строки или заказа
// больше нет).
type WarehouseInstead struct {
	State string     `json:"state"`
	Codes int        `json:"codes"`
	At    *time.Time `json:"at"`
}

// WarehouseDeleted — удалённый заказ в списке.
type WarehouseDeleted struct {
	ID         int64     `json:"id"`
	FileID     int64     `json:"fileId"`
	Name       string    `json:"name"`
	Sheet      string    `json:"sheet"`
	Client     string    `json:"client"`
	Importer   string    `json:"importer"`
	Author     string    `json:"author"`
	CreatedAt  time.Time `json:"createdAt"`
	DeletedAt  time.Time `json:"deletedAt"`
	DeletedBy  string    `json:"deletedBy"`
	Rows       int       `json:"rows"`
	Codes      int       `json:"codes"`
	Stage      string    `json:"stage"`
	WriteoffID int64     `json:"writeoffId"`
}

// WarehouseDeletedFile — удалённый заказ с таблицей; Fields — поля сайта, заполненные хоть в одной строке.
type WarehouseDeletedFile struct {
	WarehouseDeleted
	SentAt *time.Time             `json:"sentAt"`
	Fields []WarehouseField       `json:"fields"`
	Lines  []WarehouseDeletedLine `json:"lines"`
}

// WarehouseField — столбец таблицы удалённого заказа.
type WarehouseField struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// WarehouseDeletedLine — строка удалённого заказа; Values — значения всех его Fields (пустые — "").
type WarehouseDeletedLine struct {
	No        int               `json:"no"`
	Values    map[string]string `json:"values"`
	Pairs     int               `json:"pairs"`
	Stage     string            `json:"stage"`
	StageNote string            `json:"stageNote"`
	Marks     int               `json:"marks"`
	Applied   bool              `json:"applied"`
}

// Что случилось с накладной (WarehouseRefusal.What) и чем кончилось (Outcome).
const (
	refusalWhole    = "refusal"  // отклонена накладная или её позиции
	refusalShortage = "shortage" // принято, но часть кодов не приехала
	outcomeResent   = "resent"   // все строки отправлены снова
	outcomeOpen     = "open"
)

// WarehouseRefusal — отказ или недостача по накладной BillID вида BillKind: Codes кодов из Total.
type WarehouseRefusal struct {
	At            time.Time  `json:"at"`
	BillKind      string     `json:"billKind"`
	BillID        int64      `json:"billId"`
	From          string     `json:"from"`
	To            string     `json:"to"`
	What          string     `json:"what"`
	Codes         int        `json:"codes"`
	Total         int        `json:"total"`
	Reason        string     `json:"reason"`
	BySystem      bool       `json:"bySystem"`
	Outcome       string     `json:"outcome"`
	OutcomeBillID int64      `json:"outcomeBillId"`
	OutcomeAt     *time.Time `json:"outcomeAt"`
}

// WarehouseCode — найденный код: где он и что с ним было.
type WarehouseCode struct {
	Found     bool                `json:"found"`
	Code      string              `json:"code"`
	Written   bool                `json:"written"`
	FileID    int64               `json:"fileId"`
	FileName  string              `json:"fileName"`
	DeletedID int64               `json:"deletedId"`
	Client    string              `json:"client"`
	SourceRow int                 `json:"sourceRow"`
	RowNo     int                 `json:"rowNo"`
	Title     string              `json:"title"`
	Where     string              `json:"where"`
	Steps     []WarehouseCodeStep `json:"steps"`
}

// WarehouseCodeStep — пройденный кодом шаг; At nil — время неизвестно.
type WarehouseCodeStep struct {
	What     string     `json:"what"`
	At       *time.Time `json:"at"`
	Who      string     `json:"who"`
	BillKind string     `json:"billKind"`
	BillID   int64      `json:"billId"`
	Note     string     `json:"note"`
}

// recordRow — строка заказа из raw; пусто — строки нет (nil).
func recordRow(raw repository.JSON) (*Row, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var row *Row // JSON null — тоже nil
	if err := json.Unmarshal(raw, &row); err != nil {
		return nil, fmt.Errorf("read marking row: %w", err)
	}
	return row, nil
}

// siteValue — значение ячейки key строки row; строки нет — "".
func siteValue(row *Row, key string) string {
	if row == nil {
		return ""
	}
	return strings.TrimSpace(row.Cells[key].Value)
}

// recordTitle — коротко о строке: наименование и размеры («Кроссовки мужские, р. 42»), чего нет — пропускается.
func recordTitle(row *Row) string {
	var parts []string
	if name := siteValue(row, nameField); name != "" {
		parts = append(parts, name)
	}
	if sizes := siteValue(row, "sizes"); sizes != "" {
		parts = append(parts, "р. "+sizes)
	}
	return strings.Join(parts, ", ")
}

// Writeoffs — списания за месяц month (warehouseMonth), последние сверху.
func (w *Warehouse) Writeoffs(ctx context.Context, month string) ([]WarehouseWriteoff, error) {
	_, from, to, err := warehouseMonth(month, time.Now())
	if err != nil {
		return nil, err
	}
	records, err := w.repo.MarkingWriteoffs(ctx, from, to)
	if err != nil {
		return nil, err
	}
	fields := Fields()
	out := make([]WarehouseWriteoff, 0, len(records))
	for _, r := range records {
		before, err := recordRow(r.RowBefore)
		if err != nil {
			return nil, err
		}
		now, err := recordRow(r.RowNow)
		if err != nil {
			return nil, err
		}
		item := WarehouseWriteoff{ID: r.ID, At: r.At, FileID: r.FileID, FileName: r.FileName, DeletedID: r.DeletedID, Client: r.ClientName,
			SourceRow: r.SourceRow, RowNo: r.RowNo, Title: recordTitle(before), RowsCount: r.RowsCount, Reason: r.Reason, By: r.ByName,
			Codes: r.CodeCount, Ours: r.Ours, IssuedAt: r.IssuedAt, Fields: []WarehouseFieldDiff{}, Instead: insteadOf(r, now)}
		if before == nil { // списание не записалось: какой была строка — неизвестно, сравнивать не с чем
			item.Title = recordTitle(now)
			out = append(out, item)
			continue
		}
		for _, field := range fields {
			was, is := siteValue(before, field.Key), siteValue(now, field.Key)
			if field.Rule || was == "" && is == "" {
				continue
			}
			item.Fields = append(item.Fields, WarehouseFieldDiff{Label: field.Title, Before: was, After: is, Changed: was != is})
		}
		out = append(out, item)
	}
	return out, nil
}

// insteadOf — что сейчас со строкой списания r; row — она же в нынешнем заказе (nil — нет). У заказа на доработке (onRework)
// строки без решения — у владельца, как открытые для правки.
func insteadOf(r repository.MarkingWriteoffRecord, row *Row) WarehouseInstead {
	switch {
	case row == nil:
		return WarehouseInstead{State: "gone"}
	case r.LiveCodes > 0:
		return WarehouseInstead{State: "issued", Codes: r.LiveCodes, At: r.LiveAt}
	case row.Edit == EditOpen:
		return WarehouseInstead{State: "open"}
	case row.Stage != "" && row.Stage != StageProcessing:
		return WarehouseInstead{State: "none"}
	case onRework(repository.MarkingFile{SentCount: r.SentCount, ReturnedAt: r.ReturnedAt, CreatedByRole: r.CreatedByRole}):
		return WarehouseInstead{State: "open"}
	}
	return WarehouseInstead{State: "moderation"}
}

// SetWriteoffOurs — кто платит за списание id: ours — компания, иначе клиент; записи нет — repository.ErrNotFound.
func (w *Warehouse) SetWriteoffOurs(ctx context.Context, id int64, ours bool) error {
	return w.repo.SetMarkingWriteoffOurs(ctx, id, ours)
}

// WriteoffCodesXLSX — коды списания id файлом Excel (код, когда выдан, когда списан) и его имя — по имени заказа; записи нет —
// repository.ErrNotFound.
func (w *Warehouse) WriteoffCodesXLSX(ctx context.Context, id int64) ([]byte, string, error) {
	order, codes, err := w.repo.MarkingWriteoffCodes(ctx, id)
	if err != nil {
		return nil, "", err
	}
	name := fileNamePart(strings.TrimSuffix(order, filepath.Ext(order)))
	if name == "" {
		name = fmt.Sprintf("заказ %d", id)
	}
	body, err := writtenCodesXLSX(codes)
	return body, name + " — списанные коды.xlsx", err
}

// writtenCodesXLSX — файл Excel списанных кодов, по образцу codesXLSX: все ячейки — текстом, время — Казахстана.
func writtenCodesXLSX(codes []repository.MarkingWrittenCode) ([]byte, error) {
	book := excelize.NewFile()
	defer book.Close()
	const sheet, dateTime = "Коды", "02.01.2006 15:04"
	if err := book.SetSheetName("Sheet1", sheet); err != nil {
		return nil, err
	}
	lines := [][]string{{"Код маркировки", "Выдан", "Списан"}}
	for _, code := range codes {
		lines = append(lines, []string{code.Code, code.IssuedAt.In(waybillZone).Format(dateTime), code.WrittenAt.In(waybillZone).Format(dateTime)})
	}
	for r, line := range lines {
		for c, value := range line {
			cell, _ := excelize.CoordinatesToCellName(c+1, r+1)
			if err := book.SetCellStr(sheet, cell, value); err != nil {
				return nil, err
			}
		}
	}
	last := fmt.Sprintf("C%d", len(lines))
	text, _ := book.NewStyle(&excelize.Style{NumFmt: 49})
	bold, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}, NumFmt: 49})
	_ = book.SetCellStyle(sheet, "A1", last, text)
	_ = book.SetCellStyle(sheet, "A1", "C1", bold)
	_ = book.AddIgnoredErrors(sheet, "A1:"+last, excelize.IgnoredErrorsNumberStoredAsText)
	_ = book.SetColWidth(sheet, "A", "A", 40)
	_ = book.SetColWidth(sheet, "B", "C", 18)
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// DeletedFiles — заказы, удалённые за месяц month (warehouseMonth), последние сверху.
func (w *Warehouse) DeletedFiles(ctx context.Context, month string) ([]WarehouseDeleted, error) {
	_, from, to, err := warehouseMonth(month, time.Now())
	if err != nil {
		return nil, err
	}
	files, err := w.repo.MarkingDeletedFiles(ctx, from, to)
	if err != nil {
		return nil, err
	}
	out := make([]WarehouseDeleted, len(files))
	for i, file := range files {
		out[i] = warehouseDeleted(file)
	}
	return out, nil
}

func warehouseDeleted(file repository.MarkingDeletedFile) WarehouseDeleted {
	return WarehouseDeleted{ID: file.ID, FileID: file.FileID, Name: file.Name, Sheet: file.Sheet, Client: file.ClientName, Importer: file.ImporterName,
		Author: file.AuthorName, CreatedAt: file.FileCreatedAt, DeletedAt: file.DeletedAt, DeletedBy: file.DeletedByName, Rows: file.RowCount,
		Codes: file.CodeCount, Stage: file.Stage, WriteoffID: idOrZero(file.WriteoffID)}
}

// DeletedFile — удалённый заказ по снимку id с его таблицей; нет — repository.ErrNotFound.
func (w *Warehouse) DeletedFile(ctx context.Context, id int64) (WarehouseDeletedFile, error) {
	file, err := w.repo.MarkingDeletedFile(ctx, id)
	if err != nil {
		return WarehouseDeletedFile{}, err
	}
	var rows []Row
	if err := json.Unmarshal(file.TableRows, &rows); err != nil {
		return WarehouseDeletedFile{}, fmt.Errorf("read deleted marking file %d: %w", id, err)
	}
	out := WarehouseDeletedFile{WarehouseDeleted: warehouseDeleted(file), SentAt: file.SentAt, Fields: []WarehouseField{}, Lines: make([]WarehouseDeletedLine, len(rows))}
	for _, field := range Fields() {
		if !field.Rule && slices.ContainsFunc(rows, func(row Row) bool { return siteValue(&row, field.Key) != "" }) {
			out.Fields = append(out.Fields, WarehouseField{Key: field.Key, Label: field.Title})
		}
	}
	for i, row := range rows {
		values := make(map[string]string, len(out.Fields))
		for _, field := range out.Fields {
			values[field.Key] = siteValue(&row, field.Key)
		}
		pairs, _ := parseCount(row.Cells["totalPairs"].Value)
		out.Lines[i] = WarehouseDeletedLine{No: i + 1, Values: values, Pairs: pairs, Stage: row.Stage, StageNote: row.StageNote, Marks: row.Marks, Applied: row.Applied}
	}
	return out, nil
}

// refusedRow — строка заказа в накладных.
type refusedRow struct {
	FileID    int64
	SourceRow int
}

// Refusals — отказы и недостачи по накладным, решённые в месяце month (warehouseMonth), последние сверху. Логист решает
// строки накладной по одной: в счёт — только решённые в этом месяце, время — последней из них.
func (w *Warehouse) Refusals(ctx context.Context, month string) ([]WarehouseRefusal, error) {
	_, from, to, err := warehouseMonth(month, time.Now())
	if err != nil {
		return nil, err
	}
	bills, err := w.repo.MarkingRefusedBills(ctx, from, to)
	if err != nil {
		return nil, err
	}
	out := []WarehouseRefusal{}
	var decided []map[refusedRow]time.Time // по записи out: её строки и время решения
	files, first := map[string][]int64{}, map[string]time.Time{}
	for _, bill := range bills {
		for _, what := range []string{refusalWhole, refusalShortage} {
			item, rows := billRefusal(bill, what, from, to)
			if len(rows) == 0 {
				continue
			}
			out, decided = append(out, item), append(decided, rows)
			for row, at := range rows {
				if !slices.Contains(files[bill.Kind], row.FileID) {
					files[bill.Kind] = append(files[bill.Kind], row.FileID)
				}
				if earliest, ok := first[bill.Kind]; !ok || at.Before(earliest) {
					first[bill.Kind] = at
				}
			}
		}
	}
	later := map[string]map[refusedRow][]repository.MarkingBillRow{}
	for kind := range files {
		rows, err := w.repo.MarkingBillRowsAfter(ctx, kind, first[kind], files[kind])
		if err != nil {
			return nil, err
		}
		later[kind] = map[refusedRow][]repository.MarkingBillRow{}
		for _, row := range rows {
			key := refusedRow{row.FileID, row.SourceRow}
			later[kind][key] = append(later[kind][key], row)
		}
	}
	for i := range out {
		if last := resentIn(decided[i], later[out[i].BillKind]); last != nil {
			out[i].Outcome, out[i].OutcomeBillID, out[i].OutcomeAt = outcomeResent, last.BillID, &last.CreatedAt
		}
	}
	slices.SortStableFunc(out, func(a, b WarehouseRefusal) int { return b.At.Compare(a.At) })
	return out, nil
}

// billRefusal — отказ или недостача (what) накладной bill по позициям, решённым в [from, to), и строки этих позиций с временем
// решения; таких нет — строк нет. У накладной, отклонённой целиком импортёром или клиентом, решений по позициям нет: они —
// её статус, время и причина.
func billRefusal(bill repository.MarkingRefusedBill, what string, from, to time.Time) (WarehouseRefusal, map[refusedRow]time.Time) {
	out := WarehouseRefusal{BillKind: bill.Kind, BillID: bill.ID, From: bill.From, To: bill.To, What: what, Total: bill.CodeCount, Reason: bill.Note, Outcome: outcomeOpen}
	rows := map[refusedRow]time.Time{}
	var notes []string
	for _, item := range bill.Items {
		status, at, count, bySystem := item.Status, item.DecidedAt, item.Count, item.BySystem
		if status == "" {
			status, bySystem = bill.Status, bill.RejectedBySystem
		}
		if at == nil {
			at = bill.DecidedAt
		}
		if what == refusalShortage {
			count, bySystem = item.Missing, false
		}
		if (status == repository.MarkingShipmentRejected) != (what == refusalWhole) || count == 0 || at == nil || at.Before(from) || !at.Before(to) {
			continue
		}
		rows[refusedRow{item.FileID, item.SourceRow}] = *at
		out.Codes += count
		out.BySystem = out.BySystem || bySystem
		if at.After(out.At) {
			out.At = *at
		}
		if item.Note != "" && !slices.Contains(notes, item.Note) {
			notes = append(notes, item.Note)
		}
	}
	if out.Reason == "" {
		out.Reason = strings.Join(notes, "; ")
	}
	return out, rows
}

// resentIn — самая поздняя из накладных later, в которых есть строки rows; хоть одной строки нет ни в одной накладной,
// созданной после решения по ней, — nil.
func resentIn(rows map[refusedRow]time.Time, later map[refusedRow][]repository.MarkingBillRow) *repository.MarkingBillRow {
	var last *repository.MarkingBillRow
	for row, decided := range rows {
		found := false
		for i, bill := range later[row] {
			if !bill.CreatedAt.After(decided) {
				continue
			}
			found = true
			if last == nil || bill.CreatedAt.After(last.CreatedAt) {
				last = &later[row][i]
			}
		}
		if !found {
			return nil
		}
	}
	return last
}

// Code — путь кода code (пробелы по краям не в счёт; пустой — ошибка проверки); нет ни среди живых, ни среди списанных — nil.
func (w *Warehouse) Code(ctx context.Context, code string) (*WarehouseCode, error) {
	code = strings.TrimSpace(code)
	switch {
	case code == "":
		return nil, &service.ValidationError{Field: "code", Message: "Введите код"}
	case !utf8.ValidString(code) || strings.ContainsRune(code, 0): // такой текст база не принимает
		return nil, nil
	}
	trail, err := w.repo.MarkingCodeTrail(ctx, code)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	row, err := recordRow(trail.Row)
	if err != nil {
		return nil, err
	}
	out := &WarehouseCode{Found: true, Code: trail.Code, Written: trail.Written, FileID: trail.FileID, FileName: trail.FileName, DeletedID: trail.DeletedID,
		Client: trail.ClientName, SourceRow: trail.SourceRow, RowNo: trail.RowNo, Title: recordTitle(row)}
	out.Where, out.Steps = codeSteps(trail, row)
	return out, nil
}

// codeSteps — где код сейчас и пройденные им шаги; row — его строка заказа (nil — неизвестна). Без логистики
// (MarkingShipment.DirectID) приёмки логистом и накладной от него импортёру не было — таких шагов нет.
func codeSteps(t repository.MarkingCodeTrail, row *Row) (where string, steps []WarehouseCodeStep) {
	add := func(what string, at *time.Time, who, kind string, bill int64, note string) {
		steps = append(steps, WarehouseCodeStep{What: what, At: at, Who: who, BillKind: kind, BillID: bill, Note: note})
	}
	add("issued", &t.IssuedAt, t.ImporterName, "", 0, "")
	if t.Written {
		add("written", &t.WrittenAt, t.WrittenBy, "", 0, t.Reason)
		return "written", steps
	}
	where = "clients"
	if row != nil && row.Applied {
		add("applied", row.AppliedAt, t.OwnerName, "", 0, "")
	} else if t.BillID != 0 {
		add("applied", nil, t.OwnerName, "", 0, "")
	}
	if t.BillID == 0 {
		return where, steps
	}
	where = "cargo"
	note := ""
	if t.Direct {
		note = repository.MarkingNoCargo
	}
	add("sent", t.SentAt, t.SentBy, repository.MarkingBillCargo, t.BillID, note)
	if t.CargoAccepted && !t.Direct {
		add("cargo", t.CargoAt, t.CargoName, repository.MarkingBillCargo, t.BillID, "")
	}
	if t.ImporterBillID != 0 && !t.Direct {
		add("toImporter", t.ToImporterAt, t.ToImporterBy, repository.MarkingBillImporter, t.ImporterBillID, "")
	}
	if !t.ImporterAccepted {
		return where, steps
	}
	where = "importers"
	add("importer", t.ImporterAt, t.ImporterTo, repository.MarkingBillImporter, t.ImporterBillID, "")
	if t.CirculatedAt != nil {
		add("circulated", t.CirculatedAt, t.CirculatedBy, "", 0, "")
	}
	if t.HandedAt == nil {
		return where, steps
	}
	if t.ClientBillID == 0 { // принимать накладную было некому: код у клиента с самой передачи
		add("handed", t.HandedAt, t.HandedBy, "", 0, "")
		add("client", t.HandedAt, t.ClientName, "", 0, "Без накладной")
		return "client", steps
	}
	add("handed", t.HandedAt, t.HandedBy, repository.MarkingBillClient, t.ClientBillID, "")
	if !t.ClientAccepted {
		return "transit", steps
	}
	add("client", t.ClientAt, t.ClientTo, repository.MarkingBillClient, t.ClientBillID, "")
	return "client", steps
}
