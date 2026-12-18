package marking

import (
	"bytes"
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

// Текст клиента в CSV карго: значение, которое Excel выполнил бы как формулу, получает апостроф в начале.
func TestCSVText(t *testing.T) {
	for value, want := range map[string]string{
		"":             "",
		"Кроссовки 42": "Кроссовки 42",
		"A-15":         "A-15",
		"=1+1":         "'=1+1",
		"+77011234567": "'+77011234567",
		"-5":           "'-5",
		"@x":           "'@x",
		"\tfoo":        "'\tfoo",
		"\rfoo":        "'\rfoo",
	} {
		if got := csvText(value); got != want {
			t.Errorf("csvText(%q) = %q, ждали %q", value, got, want)
		}
	}
}

// keyFiles — передачи в памяти для ShipmentByKey и отправки (остальные методы FileRepository тесту не нужны): карго 6,
// заказ 1 клиента 1 открыт ему, у строки 5 — «Коды нанесены». inside не nil — CreateMarkingShipment сообщает в него, что вошёл, и ждёт release.
type keyFiles struct {
	FileRepository
	inside, release chan struct{}

	mu        sync.Mutex
	shipments []repository.MarkingShipment
}

func (r *keyFiles) UserByID(_ context.Context, id int64) (repository.User, error) {
	if id != 6 {
		return repository.User{}, repository.ErrNotFound
	}
	return repository.User{ID: id, Role: repository.RoleCargo}, nil
}

func (r *keyFiles) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	if id != 1 {
		return repository.MarkingFile{}, repository.ErrNotFound
	}
	client, opened := int64(1), time.Now()
	return repository.MarkingFile{ID: id, Name: "Заказ", CreatedBy: &client, MarksOpenedAt: &opened,
		TableRows: []byte(`[{"sourceRow":5,"cells":{},"stage":"received","marks":1,"applied":true}]`)}, nil
}

func (r *keyFiles) CreateMarkingShipment(_ context.Context, clientID, cargoID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if r.inside != nil {
		r.inside <- struct{}{}
		<-r.release
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	key := requestKey
	r.shipments = append(r.shipments, repository.MarkingShipment{ID: int64(len(r.shipments) + 1), ClientID: clientID, CargoID: cargoID,
		RequestKey: &key, Items: []byte(`[{"fileId":1,"sourceRow":5,"count":1}]`)})
	return int64(len(r.shipments)), nil
}

func (r *keyFiles) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if id < 1 || id > int64(len(r.shipments)) {
		return repository.MarkingShipment{}, repository.ErrNotFound
	}
	return r.shipments[id-1], nil
}

func (r *keyFiles) MarkingShipmentByKey(_ context.Context, clientID int64, key string) (repository.MarkingShipment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, shipment := range r.shipments {
		if shipment.ClientID == clientID && shipment.RequestKey != nil && *shipment.RequestKey == key {
			return shipment, nil
		}
	}
	return repository.MarkingShipment{}, repository.ErrNotFound
}

// Передача по ключу: своя — в виде для клиента (у удалённого карго cargoId 0), нет или чужая — ErrNotFound, ключ не
// по формату — ошибка проверки поля requestKey.
func TestShipmentByKey(t *testing.T) {
	own, foreign, gone := "own-1", "foreign_2", "gone"
	files := &keyFiles{shipments: []repository.MarkingShipment{
		{ID: 1, ClientID: 1, CargoID: 6, RequestKey: &own},
		{ID: 2, ClientID: 9, CargoID: 6, RequestKey: &foreign},
		{ID: 3, ClientID: 1, CargoID: 5, CargoDeleted: true, RequestKey: &gone},
	}}
	s := NewService(nil, files, nil, nil)
	for _, tc := range []struct {
		name, key string
		id, cargo int64
		err       error
	}{
		{"своя", own, 1, 6, nil},
		{"карго удалён", gone, 3, 0, nil},
		{"нет такой", "missing", 0, 0, repository.ErrNotFound},
		{"чужая", foreign, 0, 0, repository.ErrNotFound},
		{"пустой", "", 0, 0, errShipmentRequestKey},
		{"пробел", "a b", 0, 0, errShipmentRequestKey},
		{"кириллица", "ключ", 0, 0, errShipmentRequestKey},
		{"65 знаков", strings.Repeat("a", 65), 0, 0, errShipmentRequestKey},
	} {
		got, err := s.ShipmentByKey(t.Context(), 1, tc.key)
		if !errors.Is(err, tc.err) || got.ID != tc.id || got.CargoID != tc.cargo {
			t.Errorf("%s: %+v, %v", tc.name, got, err)
		}
	}
	var validation *service.ValidationError
	if _, err := s.ShipmentByKey(t.Context(), 1, "a/b"); !errors.As(err, &validation) || validation.Field != "requestKey" ||
		validation.Message != "Неверный ключ запроса: обновите страницу" {
		t.Errorf("неверный ключ: %v", err)
	}
}

type keyResult struct {
	shipment repository.MarkingShipment
	err      error
}

// byKey — ShipmentByKey в отдельной горутине: результат — в канал.
func byKey(ctx context.Context, s *Service, clientID int64, key string) <-chan keyResult {
	out := make(chan keyResult, 1)
	go func() {
		shipment, err := s.ShipmentByKey(ctx, clientID, key)
		out <- keyResult{shipment, err}
	}()
	return out
}

func returned(t *testing.T, name string, ch <-chan keyResult) keyResult {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(5 * time.Second):
		t.Fatalf("%s: не вернулся", name)
		return keyResult{}
	}
}

func notReturned(t *testing.T, name string, ch <-chan keyResult) {
	t.Helper()
	select {
	case r := <-ch:
		t.Fatalf("%s: вернулся до конца отправки: %+v", name, r)
	case <-time.After(50 * time.Millisecond):
	}
}

// Замок клиента: запрос по ключу во время отправки того же клиента ждёт её конца и находит созданную передачу; другой
// клиент не ждёт; отменённый во время ожидания — context.Canceled, замок после него работает.
func TestShipmentByKeyWaitsForShipment(t *testing.T) {
	files := &keyFiles{inside: make(chan struct{}), release: make(chan struct{})}
	s := NewService(nil, files, nil, nil)
	key := "k1"
	created := make(chan keyResult, 1)
	go func() {
		shipment, _, err := s.CreateShipment(context.Background(), 1, 6, &key, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 1}})
		created <- keyResult{shipment, err}
	}()
	<-files.inside

	if r := returned(t, "другой клиент", byKey(t.Context(), s, 9, key)); !errors.Is(r.err, repository.ErrNotFound) {
		t.Errorf("другой клиент: %+v", r)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancelled := byKey(ctx, s, 1, key)
	notReturned(t, "отменяемый", cancelled)
	cancel()
	if r := returned(t, "отменённый", cancelled); !errors.Is(r.err, context.Canceled) {
		t.Errorf("отменённый: %+v", r)
	}

	waiting := byKey(t.Context(), s, 1, key)
	notReturned(t, "тот же клиент", waiting)
	close(files.release)
	first := returned(t, "отправка", created)
	if first.err != nil || first.shipment.ID != 1 {
		t.Fatalf("отправка: %+v", first)
	}
	if r := returned(t, "тот же клиент", waiting); r.err != nil || r.shipment.ID != first.shipment.ID {
		t.Errorf("тот же клиент после отправки: %+v", r)
	}
	if r := returned(t, "после всех", byKey(t.Context(), s, 1, key)); r.err != nil || r.shipment.ID != 1 {
		t.Errorf("после всех: %+v", r)
	}
}

// waybillFiles — передачи, заказ 1, коды передач и все коды строк в памяти для ShipmentWaybillXLSX (остальные методы
// FileRepository тесту не нужны): у строки 5 — 3 коробки по 2 пары, номер 3 (код коробки 3-003), коды C5-1…C5-6; у 6 —
// коробка без номера, код C6-1; у 7 — коробок нет, коды C7-1…C7-4.
type waybillFiles struct {
	FileRepository
	shipments []repository.MarkingShipment
	codes     map[int64][]repository.MarkingCode
}

func (r *waybillFiles) MarkingCodes(_ context.Context, fileID int64, sourceRow int) ([]string, error) {
	if fileID != 1 {
		return nil, nil
	}
	return map[int][]string{5: {"C5-1", "C5-2", "C5-3", "C5-4", "C5-5", "C5-6"}, 6: {"C6-1"}, 7: {"C7-1", "C7-2", "C7-3", "C7-4"}}[sourceRow], nil
}

func (r *waybillFiles) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	if id < 1 || id > int64(len(r.shipments)) {
		return repository.MarkingShipment{}, repository.ErrNotFound
	}
	return r.shipments[id-1], nil
}

func (r *waybillFiles) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	if id != 1 {
		return repository.MarkingFile{}, repository.ErrNotFound
	}
	return repository.MarkingFile{ID: id, Name: "заказ.xlsx", TableRows: []byte(`[
		{"sourceRow":5,"boxNo":3,"cells":{"article":{"value":"A5"},"boxes":{"value":"3"},"pairsPerBox":{"value":"2"}}},
		{"sourceRow":6,"cells":{"article":{"value":"A6"},"boxes":{"value":"1"}}},
		{"sourceRow":7,"cells":{"article":{"value":"A7"}}}]`)}, nil
}

func (r *waybillFiles) MarkingShipmentCodes(_ context.Context, id int64) ([]repository.MarkingCode, error) {
	return r.codes[id], nil
}

// waybillRows — листы книги: имена по порядку и строки каждого (GetRows: пустые ячейки в конце строки отрезаны).
func waybillRows(t *testing.T, body []byte) ([]string, map[string][][]string) {
	t.Helper()
	book, err := excelize.OpenReader(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	out := map[string][][]string{}
	for _, sheet := range book.GetSheetList() {
		rows, err := book.GetRows(sheet)
		if err != nil {
			t.Fatal(err)
		}
		out[sheet] = rows
	}
	return book.GetSheetList(), out
}

func sameRows(got, want [][]string) bool {
	return slices.EqualFunc(got, want, func(a, b []string) bool { return slices.Equal(a, b) })
}

// Накладная: шапка с номером и датой по UTC+5 (отправлена 17.12 в 20:30 UTC — уже 18.12), отправитель, логистика,
// статус и даты; таблица позиций снимка с кодом коробки из заказа, «Коробок» — различные коробки кодов передачи (кодов
// нет — ячейка заказа), «Принято» по статусу; «Итого»; лист «Коды» — коды передачи с номерами коробок как на этикетках
// (по всем кодам строки), у отклонённой (коды отвязаны) листа нет. Решена часть строк — «Принимается: решено N из M»,
// у ждущей строки «Принято» пусто; принята с отклонёнными строками — «Принято частично: отклонено N» и колонка «Причина
// отказа». Видят отправитель и логистика,
// чужому и несуществующей — ErrNotFound.
func TestShipmentWaybillXLSX(t *testing.T) {
	created := time.Date(2026, 12, 17, 20, 30, 0, 0, time.UTC)
	decided := time.Date(2026, 12, 18, 4, 0, 0, 0, time.UTC)
	items := []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":2,"status":"accepted"},
		{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"name":"Ботинки","article":"A6","sizes":"37-1","count":1,"status":"accepted"}]`)
	head := func(id, status string) [][]string {
		return [][]string{{"Накладная № " + id + " от 18.12.2026"}, {"Отправитель", "ТОО Клиент"}, {"Получатель (логистика)", "Логистика Восток"},
			{"Статус", status}}
	}
	columns := []string{"№", "Заказ", "Код коробки", "Коробок", "Артикул", "Наименование", "Размеры", "Кодов", "Принято"}
	files := &waybillFiles{
		shipments: []repository.MarkingShipment{
			{ID: 1, Status: repository.MarkingShipmentAccepted, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, DecidedAt: &decided, Items: items},
			{ID: 2, Status: repository.MarkingShipmentSent, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":7,"name":"Туфли","article":"A7","count":4,"status":"sent"}]`)},
			{ID: 3, Status: repository.MarkingShipmentRejected, Note: "брак", ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6,
				CargoName: "Логистика Восток", CreatedAt: created, DecidedAt: &decided,
				Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":2,"status":"rejected","note":"брак"}]`)},
			{ID: 4, Status: repository.MarkingShipmentAccepted, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, DecidedAt: &decided,
				Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":2,"status":"accepted"}]`)},
			// Принимается: строка 5 принята, 6 ждёт.
			{ID: 5, Status: repository.MarkingShipmentSent, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":2,"status":"accepted"},
					{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"name":"Ботинки","article":"A6","sizes":"37-1","count":1,"status":"sent"}]`)},
			// Принято частично: строка 5 принята, 6 отклонена (её коды отвязаны).
			{ID: 6, Status: repository.MarkingShipmentAccepted, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, DecidedAt: &decided,
				Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":2,"status":"accepted"},
					{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"name":"Ботинки","article":"A6","sizes":"37-1","count":1,"status":"rejected","note":"нет коробки"}]`)},
			// Принята целиком старым кодом (до 000096): у строки нет статуса — решение передачи.
			{ID: 7, Status: repository.MarkingShipmentAccepted, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
				CreatedAt: created, DecidedAt: &decided,
				Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"name":"Ботинки","article":"A6","sizes":"37-1","count":1}]`)},
			// Отклонила система: строка — с отметкой bySystem.
			{ID: 8, Status: repository.MarkingShipmentRejected, Note: "Логистика удалена", RejectedBySystem: true, ClientID: 1,
				ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток", CreatedAt: created, DecidedAt: &decided,
				Items: []byte(`[{"fileId":1,"fileName":"заказ.xlsx","sourceRow":7,"name":"Туфли","article":"A7","count":4,"status":"rejected","note":"Логистика удалена","bySystem":true}]`)},
		},
		codes: map[int64][]repository.MarkingCode{
			// Передача 1 — 2-й и 3-й коды строки 5: на этикетках они в 1-й и 2-й коробке.
			1: {{FileID: 1, SourceRow: 5, Code: "C5-2"}, {FileID: 1, SourceRow: 5, Code: "C5-3"}, {FileID: 1, SourceRow: 6, Code: "C6-1"}},
			2: {{FileID: 1, SourceRow: 7, Code: "C7-1"}, {FileID: 1, SourceRow: 7, Code: "C7-2"}, {FileID: 1, SourceRow: 7, Code: "C7-3"},
				{FileID: 1, SourceRow: 7, Code: "C7-4"}},
			// Передача 4 — 4-й и 5-й коды строки 5: 2-я и 3-я коробки.
			4: {{FileID: 1, SourceRow: 5, Code: "C5-4"}, {FileID: 1, SourceRow: 5, Code: "C5-5"}},
			7: {{FileID: 1, SourceRow: 6, Code: "C6-1"}},
			5: {{FileID: 1, SourceRow: 5, Code: "C5-1"}, {FileID: 1, SourceRow: 5, Code: "C5-2"}, {FileID: 1, SourceRow: 6, Code: "C6-1"}},
			6: {{FileID: 1, SourceRow: 5, Code: "C5-3"}, {FileID: 1, SourceRow: 5, Code: "C5-4"}},
		},
	}
	s := NewService(nil, files, nil, nil)
	for _, tc := range []struct {
		name           string
		id, user       int64
		sheets         []string
		waybill, codes [][]string
	}{
		{"принята, отправитель", 1, 1, []string{"Накладная", "Коды"},
			slices.Concat(head("1", "Принято"), [][]string{{"Отправлено", "18.12.2026 01:30"}, {"Принято", "18.12.2026 09:00"}, nil, columns,
				{"1", "заказ.xlsx", "3-003", "2", "A5", "Сапоги", "36-2", "2", "2"}, // коробок — по кодам передачи, не 3 из заказа
				{"2", "заказ.xlsx", "", "1", "A6", "Ботинки", "37-1", "1", "1"},
				{"Итого", "", "", "3", "", "", "", "3", "3"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"},
				{"заказ.xlsx", "3-003-001", "A5", "C5-2"}, {"заказ.xlsx", "3-003-002", "A5", "C5-3"}, {"заказ.xlsx", "", "A6", "C6-1"}}},
		{"ждёт приёмки, логистика", 2, 6, []string{"Накладная", "Коды"},
			slices.Concat(head("2", "Ждёт приёмки"), [][]string{{"Отправлено", "18.12.2026 01:30"}, nil, columns,
				{"1", "заказ.xlsx", "", "", "A7", "Туфли", "", "4"},
				{"Итого", "", "", "", "", "", "", "4"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"}, {"заказ.xlsx", "", "A7", "C7-1"}, {"заказ.xlsx", "", "A7", "C7-2"},
				{"заказ.xlsx", "", "A7", "C7-3"}, {"заказ.xlsx", "", "A7", "C7-4"}}},
		{"отклонена", 3, 1, []string{"Накладная"},
			slices.Concat(head("3", "Отклонено"), [][]string{{"Причина", "брак"}, {"Отправлено", "18.12.2026 01:30"}, {"Отклонено", "18.12.2026 09:00"},
				nil, append(slices.Clone(columns), "Причина отказа"),
				{"1", "заказ.xlsx", "3-003", "3", "A5", "Сапоги", "36-2", "2", "0", "брак"}, // кодов нет — коробок из заказа
				{"Итого", "", "", "3", "", "", "", "2", "0"}}),
			nil},
		{"часть строки: 4-й и 5-й коды", 4, 1, []string{"Накладная", "Коды"},
			slices.Concat(head("4", "Принято"), [][]string{{"Отправлено", "18.12.2026 01:30"}, {"Принято", "18.12.2026 09:00"}, nil, columns,
				{"1", "заказ.xlsx", "3-003", "2", "A5", "Сапоги", "36-2", "2", "2"},
				{"Итого", "", "", "2", "", "", "", "2", "2"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"},
				{"заказ.xlsx", "3-003-002", "A5", "C5-4"}, {"заказ.xlsx", "3-003-003", "A5", "C5-5"}}},
		{"принимается: решено 1 из 2", 5, 6, []string{"Накладная", "Коды"},
			slices.Concat(head("5", "Принимается: решено 1 из 2"), [][]string{{"Отправлено", "18.12.2026 01:30"}, nil, columns,
				{"1", "заказ.xlsx", "3-003", "1", "A5", "Сапоги", "36-2", "2", "2"},
				{"2", "заказ.xlsx", "", "1", "A6", "Ботинки", "37-1", "1"}, // ждёт — «Принято» пусто
				{"Итого", "", "", "2", "", "", "", "3", "2"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"},
				{"заказ.xlsx", "3-003-001", "A5", "C5-1"}, {"заказ.xlsx", "3-003-001", "A5", "C5-2"}, {"заказ.xlsx", "", "A6", "C6-1"}}},
		{"принято частично: отклонено 1", 6, 1, []string{"Накладная", "Коды"},
			slices.Concat(head("6", "Принято частично: отклонено 1"), [][]string{{"Отправлено", "18.12.2026 01:30"}, {"Принято", "18.12.2026 09:00"},
				nil, append(slices.Clone(columns), "Причина отказа"),
				{"1", "заказ.xlsx", "3-003", "1", "A5", "Сапоги", "36-2", "2", "2"},
				{"2", "заказ.xlsx", "", "1", "A6", "Ботинки", "37-1", "1", "0", "нет коробки"},
				{"Итого", "", "", "2", "", "", "", "3", "2"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"},
				{"заказ.xlsx", "3-003-002", "A5", "C5-3"}, {"заказ.xlsx", "3-003-002", "A5", "C5-4"}}},
		{"принята старым кодом", 7, 1, []string{"Накладная", "Коды"},
			slices.Concat(head("7", "Принято"), [][]string{{"Отправлено", "18.12.2026 01:30"}, {"Принято", "18.12.2026 09:00"}, nil, columns,
				{"1", "заказ.xlsx", "", "1", "A6", "Ботинки", "37-1", "1", "1"},
				{"Итого", "", "", "1", "", "", "", "1", "1"}}),
			[][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"}, {"заказ.xlsx", "", "A6", "C6-1"}}},
		{"отклонила система", 8, 1, []string{"Накладная"},
			slices.Concat(head("8", "Отклонено"), [][]string{{"Причина", "Отклонила система: Логистика удалена"}, {"Отправлено", "18.12.2026 01:30"},
				{"Отклонено", "18.12.2026 09:00"}, nil, append(slices.Clone(columns), "Причина отказа"),
				{"1", "заказ.xlsx", "", "", "A7", "Туфли", "", "4", "0", "Отклонила система: Логистика удалена"},
				{"Итого", "", "", "", "", "", "", "4", "0"}}),
			nil},
	} {
		body, name, err := s.ShipmentWaybillXLSX(t.Context(), tc.id, tc.user)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if want := "Накладная " + strconv.FormatInt(tc.id, 10) + ".xlsx"; name != want {
			t.Errorf("%s: имя %q, ждали %q", tc.name, name, want)
		}
		sheets, rows := waybillRows(t, body)
		if !slices.Equal(sheets, tc.sheets) {
			t.Errorf("%s: листы %v, ждали %v", tc.name, sheets, tc.sheets)
		}
		if !sameRows(rows["Накладная"], tc.waybill) {
			t.Errorf("%s: накладная\n%q\nждали\n%q", tc.name, rows["Накладная"], tc.waybill)
		}
		if !sameRows(rows["Коды"], tc.codes) {
			t.Errorf("%s: коды\n%q\nждали\n%q", tc.name, rows["Коды"], tc.codes)
		}
	}
	for _, tc := range []struct {
		name     string
		id, user int64
	}{{"чужой клиент", 1, 9}, {"другая логистика", 1, 7}, {"нет такой", 99, 1}} {
		if body, name, err := s.ShipmentWaybillXLSX(t.Context(), tc.id, tc.user); !errors.Is(err, repository.ErrNotFound) || body != nil || name != "" {
			t.Errorf("%s: %d байт, %q, %v", tc.name, len(body), name, err)
		}
	}
}
