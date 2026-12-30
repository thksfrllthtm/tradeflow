package marking

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/xuri/excelize/v2"
)

// recordsRepo — подделка части «records» склада; остальных методов нет.
type recordsRepo struct {
	WarehouseRepository
	writeoffs []repository.MarkingWriteoffRecord
	bills     []repository.MarkingRefusedBill
	later     map[string][]repository.MarkingBillRow
	trail     *repository.MarkingCodeTrail
	deleted   repository.MarkingDeletedFile
	from, to  time.Time
	asked     string
}

func (r *recordsRepo) MarkingWriteoffs(_ context.Context, from, to time.Time) ([]repository.MarkingWriteoffRecord, error) {
	r.from, r.to = from, to
	return r.writeoffs, nil
}

func (r *recordsRepo) MarkingWriteoffCodes(context.Context, int64) (string, []repository.MarkingWrittenCode, error) {
	return "Туфли/пробный.xlsx", []repository.MarkingWrittenCode{{Code: "=0104", IssuedAt: may(1, 20), WrittenAt: may(2, 3)}}, nil
}

func (r *recordsRepo) MarkingDeletedFile(context.Context, int64) (repository.MarkingDeletedFile, error) {
	return r.deleted, nil
}

func (r *recordsRepo) MarkingRefusedBills(context.Context, time.Time, time.Time) ([]repository.MarkingRefusedBill, error) {
	return r.bills, nil
}

func (r *recordsRepo) MarkingBillRowsAfter(_ context.Context, kind string, after time.Time, files []int64) ([]repository.MarkingBillRow, error) {
	r.asked += fmt.Sprintf("%s %s %v;", kind, after.UTC().Format("02"), files)
	return r.later[kind], nil
}

func (r *recordsRepo) MarkingCodeTrail(_ context.Context, code string) (repository.MarkingCodeTrail, error) {
	r.asked = code
	if r.trail == nil {
		return repository.MarkingCodeTrail{}, repository.ErrNotFound
	}
	return *r.trail, nil
}

func may(day, hour int) time.Time { return time.Date(2001, 5, day, hour, 0, 0, 0, time.UTC) }

func rowJSON(t *testing.T, row Row) repository.JSON {
	t.Helper()
	raw, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func siteCells(values ...string) map[string]Cell {
	cells := map[string]Cell{}
	for i := 0; i < len(values); i += 2 {
		cells[values[i]] = Cell{Value: values[i+1]}
	}
	return cells
}

// Что сейчас со строкой списания: снова выданы, открыта, отклонена, на модерации, заказ у владельца на доработке, строки нет.
func TestWarehouseWriteoffInstead(t *testing.T) {
	at := may(20, 0)
	sent := repository.MarkingWriteoffRecord{SentCount: 3, CreatedByRole: repository.RoleClient}
	issued := sent
	issued.LiveCodes, issued.LiveAt = 4, &at
	rework := repository.MarkingWriteoffRecord{CreatedByRole: repository.RoleImporter, ReturnedAt: &at}
	own := repository.MarkingWriteoffRecord{CreatedByRole: repository.RoleImporter}
	for name, tc := range map[string]struct {
		record repository.MarkingWriteoffRecord
		row    *Row
		want   string
	}{
		"заказа или строки нет":     {sent, nil, "gone"},
		"выданы снова":              {issued, &Row{Stage: StageReceived}, "issued"},
		"открыта":                   {sent, &Row{Edit: EditOpen}, "open"},
		"отклонённая открыта":       {sent, &Row{Stage: StageRejected, Edit: EditOpen}, "open"},
		"отклонена":                 {sent, &Row{Stage: StageRejected}, "none"},
		"просьба по отклонённой":    {sent, &Row{Stage: StageRejected, Edit: EditAsked}, "none"},
		"без решения":               {sent, &Row{}, "moderation"},
		"на обработке":              {sent, &Row{Stage: StageProcessing}, "moderation"},
		"возвращён на доработку":    {rework, &Row{}, "open"},
		"отклонена, на доработке":   {rework, &Row{Stage: StageRejected}, "none"},
		"свой заказ импортёра":      {own, &Row{}, "moderation"},
		"получена, а кодов уже нет": {sent, &Row{Stage: StageReceived}, "none"},
	} {
		got := insteadOf(tc.record, tc.row)
		if got.State != tc.want || (got.Codes == 4 && got.At == &at) != (tc.want == "issued") {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// Поля «было — стало» по подписям сайта и заголовок строки; поля правила — не поля сайта; строки уже нет — «стало» пусто; без
// записи и у всего заказа сравнивать нечего. Месяц — по времени Казахстана, неверный — ошибка проверки.
func TestWarehouseWriteoffFields(t *testing.T) {
	before := rowJSON(t, Row{SourceRow: 14, Cells: siteCells("name", "Кроссовки мужские", "sizes", "42", "color", " ", "tnved", "6404")})
	now := rowJSON(t, Row{SourceRow: 14, Cells: siteCells("name", "Кроссовки мужские", "sizes", "43", "article", "A1")})
	repo := &recordsRepo{writeoffs: []repository.MarkingWriteoffRecord{
		{ID: 1, SourceRow: 14, RowBefore: before, RowNow: now, SentCount: 1},
		{ID: 2, SourceRow: 14, RowBefore: before, RowNow: repository.JSON("null")},
		{SourceRow: 14, RowNow: now, SentCount: 1, Reason: repository.MarkingWriteoffUnknown},
		{ID: 3, Reason: repository.MarkingWriteoffDeleted, DeletedID: 8, RowsCount: 6},
	}}
	got, err := NewWarehouse(repo).Writeoffs(t.Context(), "2001-05")
	if err != nil || len(got) != 4 {
		t.Fatalf("%+v, %v", got, err)
	}
	if want := time.Date(2001, 4, 30, 19, 0, 0, 0, time.UTC); !repo.from.Equal(want) || !repo.to.Equal(want.AddDate(0, 1, 1)) {
		t.Errorf("границы: %s — %s", repo.from, repo.to)
	}
	diff := []WarehouseFieldDiff{{"Артикул", "", "A1", true}, {"Наименование", "Кроссовки мужские", "Кроссовки мужские", false}, {"Размерный ряд", "42", "43", true}}
	lost := []WarehouseFieldDiff{{"Наименование", "Кроссовки мужские", "", true}, {"Размерный ряд", "42", "", true}}
	titled := map[int]string{0: "Кроссовки мужские, р. 42", 1: "Кроссовки мужские, р. 42", 2: "Кроссовки мужские, р. 43"}
	for i, want := range [][]WarehouseFieldDiff{diff, lost, {}, {}} {
		// Подписи берутся из Fields(): у списков они из options.json, у остальных — как здесь.
		if !slices.Equal(got[i].Fields, want) || got[i].Fields == nil || got[i].Title != titled[i] {
			t.Errorf("списание %d: %q %+v", i, got[i].Title, got[i].Fields)
		}
	}
	if states := []string{got[0].Instead.State, got[1].Instead.State, got[2].Instead.State, got[3].Instead.State}; !slices.Equal(states, []string{"moderation", "gone", "moderation", "gone"}) {
		t.Errorf("сейчас: %v", states)
	}
	for _, month := range []string{"2001-13", "май", "2001-05-01"} {
		if _, err := NewWarehouse(repo).Writeoffs(t.Context(), month); err == nil {
			t.Errorf("месяц %q принят", month)
		}
	}
}

// Отказы: позиции — по времени их решения и только этого месяца; отклонённая целиком — статус, время и причина накладной;
// исход — все строки есть в накладных, созданных после решения.
func TestWarehouseRefusals(t *testing.T) {
	early, late, april, whole, client := may(5, 0), may(7, 0), may(1, 0).AddDate(0, 0, -5), may(9, 0), may(11, 0)
	accepted, rejected := repository.MarkingShipmentAccepted, repository.MarkingShipmentRejected
	item := func(row, count int, status, note string, at *time.Time) repository.MarkingShipmentItem {
		return repository.MarkingShipmentItem{FileID: 1, SourceRow: row, Count: count, Status: status, Note: note, DecidedAt: at}
	}
	system := item(3, 7, rejected, "Брак", &late)
	system.BySystem = true
	short := item(4, 50, accepted, "Нет коробки 4", &early)
	short.Missing = 20
	lost := item(5, 8, accepted, "Нет коробки 1", &client)
	lost.Missing = 2
	repo := &recordsRepo{
		bills: []repository.MarkingRefusedBill{
			{Kind: "cargo", ID: 10, From: "Клиент", To: "Логист", Status: repository.MarkingShipmentSent, CodeCount: 300, Items: []repository.MarkingShipmentItem{
				item(1, 100, rejected, "Не наш товар", &early), item(2, 5, rejected, "Не наш товар", &early), system, short,
				item(6, 40, rejected, "Апрель", &april), item(7, 98, repository.MarkingShipmentSent, "", nil)}},
			{Kind: "importer", ID: 11, From: "Логист", To: "Импортёр", Status: rejected, Note: "Импортёр отключён", RejectedBySystem: true, CodeCount: 12, DecidedAt: &whole,
				Items: []repository.MarkingShipmentItem{item(1, 10, "", "", nil), item(2, 2, "", "", nil)}},
			{Kind: "client", ID: 12, From: "Импортёр", To: "Клиент", Status: accepted, CodeCount: 8, DecidedAt: &client, Items: []repository.MarkingShipmentItem{lost}},
		},
		later: map[string][]repository.MarkingBillRow{
			"cargo": {{BillID: 20, CreatedAt: may(6, 0), FileID: 1, SourceRow: 1}, {BillID: 21, CreatedAt: may(8, 0), FileID: 1, SourceRow: 2}, {BillID: 22, CreatedAt: may(9, 0), FileID: 2, SourceRow: 4},
				// Строка 3 ушла другой накладной раньше отказа: это не повторная отправка.
				{BillID: 20, CreatedAt: may(6, 0), FileID: 1, SourceRow: 3}, {BillID: 23, CreatedAt: may(6, 0), FileID: 1, SourceRow: 4}},
			"importer": {{BillID: 31, CreatedAt: may(12, 0), FileID: 1, SourceRow: 2}, {BillID: 30, CreatedAt: may(10, 0), FileID: 1, SourceRow: 1}, {BillID: 30, CreatedAt: may(10, 0), FileID: 1, SourceRow: 2}},
		},
	}
	got, err := NewWarehouse(repo).Refusals(t.Context(), "2001-05")
	if err != nil {
		t.Fatal(err)
	}
	line := func(r WarehouseRefusal) string {
		at := "-"
		if r.OutcomeAt != nil {
			at = r.OutcomeAt.Format("02")
		}
		return fmt.Sprintf("%s %s %d %s>%s %s %d/%d %q %v %s %d %s", r.At.Format("02"), r.BillKind, r.BillID, r.From, r.To, r.What, r.Codes, r.Total, r.Reason, r.BySystem, r.Outcome, r.OutcomeBillID, at)
	}
	want := []string{
		`11 client 12 Импортёр>Клиент shortage 2/8 "Нет коробки 1" false open 0 -`,
		`09 importer 11 Логист>Импортёр refusal 12/12 "Импортёр отключён" true resent 31 12`,
		`07 cargo 10 Клиент>Логист refusal 112/300 "Не наш товар; Брак" true open 0 -`,
		`05 cargo 10 Клиент>Логист shortage 20/300 "Нет коробки 4" false resent 23 06`,
	}
	lines := make([]string, len(got))
	for i, r := range got {
		lines[i] = line(r)
	}
	if !slices.Equal(lines, want) {
		t.Errorf("отказы:\n%q\nждали\n%q", lines, want)
	}

	if none, err := NewWarehouse(&recordsRepo{}).Refusals(t.Context(), "2001-05"); err != nil || none == nil || len(none) != 0 {
		t.Errorf("пусто: %+v, %v", none, err)
	}
}

// Путь кода: место и шаги на каждом этапе, без логистики, без накладной клиенту, списанный; ненайденный — nil, пустой — ошибка.
func TestWarehouseCode(t *testing.T) {
	at := func(day int) *time.Time { return new(may(day, 0)) }
	base := repository.MarkingCodeTrail{Code: "0104", IssuedAt: may(1, 0), ImporterName: "Импортёр", OwnerName: "Клиент", ClientName: "Клиент", Row: rowJSON(t, Row{Cells: siteCells("sizes", "41")})}
	applied := base
	applied.Row = rowJSON(t, Row{Applied: true, AppliedAt: at(2), Cells: siteCells("name", "Сапоги")})
	sent := base
	sent.BillID, sent.SentAt, sent.SentBy, sent.CargoName = 7, at(3), "Админ", "Логист"
	cargo := sent
	cargo.CargoAccepted, cargo.CargoAt = true, at(4)
	way := cargo
	way.ImporterBillID, way.ToImporterAt, way.ToImporterBy, way.ImporterTo = 8, at(5), "Логист", "Импортёр 2"
	importer := way
	importer.ImporterAccepted, importer.ImporterAt = true, at(6)
	handed := importer
	handed.CirculatedAt, handed.CirculatedBy, handed.HandedAt, handed.HandedBy, handed.ClientTo = at(7), "Импортёр 2", at(8), "Импортёр 2", "Покупатель"
	transit := handed
	transit.ClientBillID = 9
	client := transit
	client.ClientAccepted, client.ClientAt = true, at(9)
	direct := importer
	direct.Direct, direct.CargoAt, direct.ToImporterAt = true, at(3), at(3)
	written := base
	written.Written, written.WrittenAt, written.WrittenBy, written.Reason = true, may(10, 0), "Админ", "stage"

	const start, shipped = "issued 01 Импортёр;", "issued 01 Импортёр;applied - Клиент;sent 03 Админ cargo/7;"
	const accepted = shipped + "cargo 04 Логист cargo/7;toImporter 05 Логист importer/8;importer 06 Импортёр 2 importer/8;"
	for name, tc := range map[string]struct {
		trail               repository.MarkingCodeTrail
		where, steps, title string
	}{
		"выдан":            {base, "clients", start, "р. 41"},
		"нанесён":          {applied, "clients", start + "applied 02 Клиент;", "Сапоги"},
		"отправлен":        {sent, "cargo", shipped, "р. 41"},
		"у логиста":        {cargo, "cargo", shipped + "cargo 04 Логист cargo/7;", "р. 41"},
		"едет импортёру":   {way, "cargo", shipped + "cargo 04 Логист cargo/7;toImporter 05 Логист importer/8;", "р. 41"},
		"у импортёра":      {importer, "importers", accepted, "р. 41"},
		"едет клиенту":     {transit, "transit", accepted + "circulated 07 Импортёр 2;handed 08 Импортёр 2 client/9;", "р. 41"},
		"у клиента":        {client, "client", accepted + "circulated 07 Импортёр 2;handed 08 Импортёр 2 client/9;client 09 Покупатель client/9;", "р. 41"},
		"клиенту без него": {handed, "client", accepted + "circulated 07 Импортёр 2;handed 08 Импортёр 2;client 08 Клиент [Без накладной];", "р. 41"},
		"без логистики":    {direct, "importers", shipped[:len(shipped)-1] + " [Без логистики];importer 06 Импортёр 2 importer/8;", "р. 41"},
		"списан":           {written, "written", start + "written 10 Админ [stage];", "р. 41"},
	} {
		repo := &recordsRepo{trail: &tc.trail}
		got, err := NewWarehouse(repo).Code(t.Context(), " 0104\n")
		if err != nil || repo.asked != "0104" {
			t.Fatalf("%s: %v, искали %q", name, err, repo.asked)
		}
		steps := ""
		for _, s := range got.Steps {
			day := "-"
			if s.At != nil {
				day = s.At.Format("02")
			}
			steps += s.What + " " + day + " " + s.Who
			if s.BillID != 0 {
				steps += fmt.Sprintf(" %s/%d", s.BillKind, s.BillID)
			}
			if s.Note != "" {
				steps += " [" + s.Note + "]"
			}
			steps += ";"
		}
		if !got.Found || got.Where != tc.where || steps != tc.steps || got.Title != tc.title || got.Written != tc.trail.Written {
			t.Errorf("%s: %s %q %q", name, got.Where, got.Title, steps)
		}
	}
	for _, code := range []string{"0104", "a\x00b", "\xff"} {
		if got, err := NewWarehouse(&recordsRepo{}).Code(t.Context(), code); got != nil || err != nil {
			t.Errorf("%q: %+v, %v", code, got, err)
		}
	}
	if _, err := NewWarehouse(&recordsRepo{}).Code(t.Context(), "  "); err == nil {
		t.Error("пустой код принят")
	}
}

// Удалённый заказ: столбцы — заполненные поля сайта по порядку сайта, пары — числом. Excel списания — коды текстом, время
// Казахстана, имя — по заказу.
func TestWarehouseDeletedFileAndCodes(t *testing.T) {
	table, err := json.Marshal([]Row{
		{SourceRow: 5, Stage: StageReceived, Marks: 20, Applied: true, Cells: siteCells("sizes", "36", "totalPairs", "1 200", "gpc", "1")},
		{SourceRow: 9, Stage: StageRejected, StageNote: "Нет фото", Cells: siteCells("name", "Туфли", "color", "")},
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := NewWarehouse(&recordsRepo{deleted: repository.MarkingDeletedFile{ID: 3, TableRows: table}}).DeletedFile(t.Context(), 3)
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, field := range got.Fields {
		keys = append(keys, field.Key)
	}
	if first := got.Lines[0]; !slices.Equal(keys, []string{"name", "sizes", "totalPairs"}) || got.Fields[0].Label != "Наименование" || first.No != 1 || first.Pairs != 1200 || first.Marks != 20 || !first.Applied ||
		first.Stage != "received" || first.Values["sizes"] != "36" || len(first.Values) != 3 {
		t.Errorf("заказ: %+v", got)
	}
	if last := got.Lines[1]; last.No != 2 || last.Pairs != 0 || last.StageNote != "Нет фото" || last.Values["name"] != "Туфли" {
		t.Errorf("строка: %+v", last)
	}

	body, name, err := NewWarehouse(&recordsRepo{}).WriteoffCodesXLSX(t.Context(), 1)
	if err != nil || name != "Туфли_пробный — списанные коды.xlsx" {
		t.Fatalf("%q, %v", name, err)
	}
	book, err := excelize.OpenReader(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	rows, err := book.GetRows("Коды")
	if err != nil || len(rows) != 2 || !slices.Equal(rows[0], []string{"Код маркировки", "Выдан", "Списан"}) || !slices.Equal(rows[1], []string{"=0104", "02.05.2001 01:00", "02.05.2001 08:00"}) {
		t.Errorf("файл: %q, %v", rows, err)
	}
}
