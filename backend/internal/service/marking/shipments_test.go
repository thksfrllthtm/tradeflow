package marking

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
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
	return repository.MarkingFile{ID: id, Name: "Заказ", CreatedBy: &client, HolderID: &client, MarksOpenedAt: &opened,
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
		shipment, _, err := s.CreateShipment(context.Background(), 1, 6, false, &key, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 1}})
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
	accepted  []string // приняты импортёром: логисту их MarkingRowsCodes не отдаёт
}

func (r *waybillFiles) MarkingRowsCodes(_ context.Context, fileID int64, _ []int, holderID int64) (map[int][]string, error) {
	if fileID != 1 {
		return nil, nil
	}
	codes := map[int][]string{5: {"C5-1", "C5-2", "C5-3", "C5-4", "C5-5", "C5-6"}, 6: {"C6-1"}, 7: {"C7-1", "C7-2", "C7-3", "C7-4"}}
	if holderID != 0 {
		for row := range codes {
			codes[row] = slices.DeleteFunc(codes[row], func(code string) bool { return slices.Contains(r.accepted, code) })
		}
	}
	return codes, nil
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
	// Коды, которые импортёр уже принял, логистике в лист «Коды» не идут, отправителю — все; не осталось ни одного — листа нет.
	for _, tc := range []struct {
		name     string
		accepted []string
		user     int64
		want     []string
	}{
		{"логистика, часть принята", []string{"C5-2"}, 6, []string{"C5-3", "C6-1"}},
		{"логистика, приняты все", []string{"C5-2", "C5-3", "C6-1"}, 6, nil},
		{"отправитель", []string{"C5-2", "C5-3", "C6-1"}, 1, []string{"C5-2", "C5-3", "C6-1"}},
	} {
		files.accepted = tc.accepted
		body, _, err := s.ShipmentWaybillXLSX(t.Context(), 1, tc.user)
		if err != nil {
			t.Fatal(err)
		}
		book, err := excelize.OpenReader(bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		if slices.Contains(book.GetSheetList(), "Коды") {
			lines, _ := book.GetRows("Коды")
			for _, line := range lines[1:] {
				got = append(got, line[3])
			}
		}
		if count, _ := book.GetCellValue("Накладная", "D9"); !slices.Equal(got, tc.want) || count != "2" {
			t.Errorf("%s: коды %v, ждали %v; коробок %q", tc.name, got, tc.want, count)
		}
		book.Close()
	}
}

// editFiles — досылка и отзыв строк передачи в памяти (остальные методы FileRepository тесту не нужны): передача 7
// клиента 1 (карго удалён — клиенту cargoId 0); заказ 1 клиента 1 открыт ему — у строки 5 «Коды нанесены», у 6 нет;
// заказ 2 клиента 1 не открыт; заказ 3 — клиента 9. err — ответ AddMarkingShipmentItems, RecallMarkingShipmentRows и
// DecideMarkingShipmentRows;
// deleted — ответ отзыва; items, rows — что дошло до репозитория (nil — не вызывался).
type editFiles struct {
	FileRepository
	err     error
	deleted bool
	items   []repository.MarkingShipmentItem
	rows    []repository.MarkingShipmentRow
}

func (r *editFiles) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	client, other, opened := int64(1), int64(9), time.Now()
	rows := []byte(`[{"sourceRow":5,"cells":{"name":{"value":"Сапоги"},"article":{"value":"A5"},"sizes":{"value":"36-2"}},"stage":"received","marks":2,"applied":true},` +
		`{"sourceRow":6,"cells":{"article":{"value":"A6"}},"stage":"received","marks":1}]`)
	switch id {
	case 1:
		return repository.MarkingFile{ID: id, Name: "Заказ", CreatedBy: &client, HolderID: &client, MarksOpenedAt: &opened, TableRows: rows}, nil
	case 2:
		return repository.MarkingFile{ID: id, Name: "Закрытый", CreatedBy: &client, HolderID: &client, TableRows: rows}, nil
	case 3:
		return repository.MarkingFile{ID: id, Name: "Чужой", CreatedBy: &other, HolderID: &other, MarksOpenedAt: &opened, TableRows: rows}, nil
	}
	return repository.MarkingFile{}, repository.ErrNotFound
}

func (r *editFiles) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	if id != 7 {
		return repository.MarkingShipment{}, repository.ErrNotFound
	}
	return repository.MarkingShipment{ID: 7, Status: repository.MarkingShipmentSent, ClientID: 1, CargoID: 5, CargoDeleted: true, Items: []byte(`[]`)}, nil
}

func (r *editFiles) AddMarkingShipmentItems(_ context.Context, id, clientID int64, items []repository.MarkingShipmentItem) error {
	r.items = items
	if r.err == nil && (id != 7 || clientID != 1) {
		return repository.ErrNotFound
	}
	return r.err
}

// DecideMarkingShipmentRows — ответ err (как у досылки и отзыва), rows — что дошло до репозитория.
func (r *editFiles) DecideMarkingShipmentRows(_ context.Context, _, _ int64, rows []repository.MarkingShipmentRow, _ bool, _ string) error {
	r.rows = rows
	return r.err
}

func (r *editFiles) RecallMarkingShipmentRows(_ context.Context, id, clientID int64, rows []repository.MarkingShipmentRow) (bool, error) {
	r.rows = rows
	if r.err == nil && (id != 7 || clientID != 1) {
		return false, repository.ErrNotFound
	}
	return r.deleted, r.err
}

// actFiles — доступ к заказам в памяти (остальные методы FileRepository тесту не нужны).
type actFiles struct {
	FileRepository
	orders map[int64]repository.MarkingAccess
}

func (r actFiles) MarkingFileAccess(_ context.Context, id int64) (repository.MarkingAccess, error) {
	if access, ok := r.orders[id]; ok {
		return access, nil
	}
	return repository.MarkingAccess{}, repository.ErrNotFound
}

// MarkingShipment — передача id клиента 50: 1 — заказы 1 и 2, 2 — заказ 2 и удалённый 99, 3 — удалённые 98 и 99, 4 — чужой
// импортёру заказ 1 и удалённый 99.
func (r actFiles) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	files := map[int64][2]int64{1: {1, 2}, 2: {2, 99}, 3: {98, 99}, 4: {1, 99}}[id]
	return repository.MarkingShipment{ID: id, Status: repository.MarkingShipmentSent, ClientID: 50, CargoID: 6,
		Items: fmt.Appendf(nil, `[{"fileId":%d,"sourceRow":5,"count":2},{"fileId":%d,"sourceRow":5,"count":3}]`, files[0], files[1])}, nil
}

// «За клиента»: клиент и поставщик — всегда они сами; администратор и автор заказа — клиент без входа; импортёр, ведущий
// чужой отправленный заказ, его только обрабатывает — ForbiddenError, а в заказе, который создал сам, действует и за клиента,
// который входит; чужой заказ — ErrNotFound, клиент входит сам, заказ создал клиент или маркировки закрыты —
// ForbiddenError, клиенты разные или заказов нет — ошибка проверки. Накладная сотруднику — только когда он действует за
// клиента по всем её заказам, удалённые не в счёт; живых нет — ErrNotFound.
func TestActingClient(t *testing.T) {
	const moderator, importer, other = 10, 20, 30
	id := func(n int64) *int64 { return &n }
	staff := func(owner, client int64, noLogin bool) repository.MarkingAccess {
		return repository.MarkingAccess{Owner: owner, OwnerRole: repository.RoleModerator, Sent: true, Holder: id(client), ClientNoLogin: noLogin}
	}
	led, unsent, closed := staff(other, 50, true), staff(other, 50, true), staff(moderator, 50, true)
	led.Assignee, unsent.Assignee, unsent.Sent, closed.Holder = id(importer), id(importer), false, nil
	s := NewService(nil, actFiles{orders: map[int64]repository.MarkingAccess{
		1: staff(moderator, 50, true), 2: led, 3: unsent, 4: closed, 5: staff(moderator, 51, true), 6: staff(moderator, 52, false),
		7: {Owner: 50, OwnerRole: repository.RoleClient, Sent: true, Holder: id(50), ClientNoLogin: true, Assignee: id(importer)},
		8: {Owner: importer, OwnerRole: repository.RoleImporter, Holder: id(50), ClientNoLogin: true},
		9: {Owner: importer, OwnerRole: repository.RoleImporter, Holder: id(53)},
	}}, nil, nil)
	for _, tc := range []struct {
		name  string
		user  int64
		role  string
		files []int64
		want  int64
		code  int // 0 — можно; 400, 403, 404
	}{
		{"клиент — сам", 50, repository.RoleClient, []int64{99}, 50, 0},
		{"поставщик — сам", 60, repository.RoleSupplier, nil, 60, 0},
		{"автор", moderator, repository.RoleModerator, []int64{1, 1}, 50, 0},
		{"администратор", 1, repository.RoleAdmin, []int64{1, 2}, 50, 0},
		{"импортёр ведёт чужой заказ — только обрабатывает", importer, repository.RoleImporter, []int64{2}, 0, 403},
		{"импортёр — автор заказа", importer, repository.RoleImporter, []int64{8}, 50, 0},
		{"импортёр — автор, клиент входит сам", importer, repository.RoleImporter, []int64{9}, 53, 0},
		{"импортёр, заказ не закреплён", importer, repository.RoleImporter, []int64{1}, 0, 404},
		{"импортёр, один из заказов чужой", importer, repository.RoleImporter, []int64{2, 1}, 0, 404},
		{"импортёр, заказ не отправлен", importer, repository.RoleImporter, []int64{3}, 0, 404},
		{"модератор, чужой", moderator, repository.RoleModerator, []int64{2}, 0, 404},
		{"закреплён, но уже не импортёр", importer, repository.RoleModerator, []int64{2}, 0, 404},
		{"нет заказа", 1, repository.RoleAdmin, []int64{99}, 0, 404},
		{"маркировки закрыты", moderator, repository.RoleModerator, []int64{4}, 0, 403},
		{"клиент входит сам", moderator, repository.RoleModerator, []int64{6}, 0, 403},
		{"клиент входит сам, администратор", 1, repository.RoleAdmin, []int64{6}, 0, 403},
		{"заказ создал клиент", importer, repository.RoleImporter, []int64{7}, 0, 403},
		{"клиенты разные", moderator, repository.RoleModerator, []int64{1, 5}, 0, 400},
		{"без заказов", moderator, repository.RoleModerator, nil, 0, 400},
	} {
		got, err := s.ActingClient(t.Context(), tc.user, tc.role, tc.files)
		if got != tc.want && tc.code == 0 || actCode(err) != tc.code {
			t.Errorf("%s: %d, %v", tc.name, got, err)
		}
	}
	for _, tc := range []struct {
		name     string
		shipment int64
		user     int64
		role     string
		want     int64
		code     int
	}{
		{"логист — сам", 1, 6, repository.RoleCargo, 6, 0},
		{"администратор", 1, 1, repository.RoleAdmin, 50, 0},
		{"автор одного из двух заказов", 1, moderator, repository.RoleModerator, 0, 404},
		{"ведёт один, другой живой — чужой", 1, importer, repository.RoleImporter, 0, 404},
		{"ведёт один, другой удалён", 2, importer, repository.RoleImporter, 0, 403},
		{"автор, второй заказ удалён", 4, moderator, repository.RoleModerator, 50, 0},
		{"живой — чужой, другой удалён", 4, importer, repository.RoleImporter, 0, 404},
		{"живых нет", 3, importer, repository.RoleImporter, 0, 404},
		{"живых нет, модератор", 3, moderator, repository.RoleModerator, 0, 404},
		{"живых нет, администратор", 3, 1, repository.RoleAdmin, 50, 0},
	} {
		if got, err := s.WaybillUser(t.Context(), tc.shipment, tc.user, tc.role); got != tc.want && tc.code == 0 || actCode(err) != tc.code {
			t.Errorf("накладная, %s: %d, %v", tc.name, got, err)
		}
	}
}

// actCode — код ответа на ошибку err: 0 — нет ошибки, -1 — неизвестная.
func actCode(err error) int {
	var forbidden *ForbiddenError
	var validation *service.ValidationError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &forbidden):
		return 403
	case errors.As(err, &validation):
		return 400
	case errors.Is(err, repository.ErrNotFound):
		return 404
	}
	return -1
}

// Досылка в передачу: позиции проверяются как при отправке (ошибка проверки, заказа нет или чужой — ErrNotFound,
// маркировки не открыты — ConflictError, без «Коды нанесены» — ошибка проверки) до репозитория; ответы репозитория:
// передачи нет или чужая — ErrNotFound, передача или строка уже решена — ConflictError, нехватка — ConflictError с Short.
// Удачная — снимок позиций из заказа (присланные поля не используются), передача — в виде для клиента.
func TestAddShipmentItems(t *testing.T) {
	short := &repository.MarkingStockShortError{Short: []repository.MarkingStockShort{{FileID: 1, SourceRow: 5, Stock: 1}}}
	row5 := []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 2}}
	for _, tc := range []struct {
		name     string
		id       int64
		items    []repository.MarkingShipmentItem
		repoErr  error
		want     string // validation, conflict, notFound
		message  string
		reached  bool // дошло до репозитория
		shortErr bool
	}{
		{"пусто", 7, nil, nil, "validation", "Выберите строки для передачи", false, false},
		{"count 0", 7, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5}}, nil, "validation", "Строка 5: укажите, сколько кодов отправить", false, false},
		{"повтор строки", 7, append(slices.Clone(row5), row5...), nil, "validation", "Строка 5 повторяется", false, false},
		{"нет заказа", 7, []repository.MarkingShipmentItem{{FileID: 99, SourceRow: 5, Count: 1}}, nil, "notFound", "", false, false},
		{"чужой заказ", 7, []repository.MarkingShipmentItem{{FileID: 3, SourceRow: 5, Count: 1}}, nil, "notFound", "", false, false},
		{"не открыт", 7, []repository.MarkingShipmentItem{{FileID: 2, SourceRow: 5, Count: 1}}, nil, "conflict", "Маркировки заказа «Закрытый» ещё не открыты", false, false},
		{"без «Коды нанесены»", 7, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 6, Count: 1}}, nil, "validation", "Строка «A6» заказа «Заказ»: сначала нанесите коды", false, false},
		{"строки нет", 7, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 99, Count: 1}}, nil, "validation", "сначала нанесите коды", false, false},
		{"чужая передача", 8, row5, nil, "notFound", "", true, false},
		{"передача решена", 7, row5, repository.ErrMarkingShipmentDecided, "conflict", "", true, false},
		{"строка решена", 7, row5, repository.ErrMarkingShipmentRowDecided, "conflict", "", true, false},
		{"нехватка", 7, row5, short, "conflict", "", true, true},
	} {
		files := &editFiles{err: tc.repoErr}
		_, err := NewService(nil, files, nil, nil).AddShipmentItems(t.Context(), tc.id, 1, tc.items)
		var validation *service.ValidationError
		var conflict *ConflictError
		switch tc.want {
		case "validation":
			if !errors.As(err, &validation) || validation.Field != "items" || !strings.Contains(validation.Message, tc.message) {
				t.Errorf("%s: %v, ждали ошибку проверки «%s»", tc.name, err, tc.message)
			}
		case "conflict":
			if !errors.As(err, &conflict) || !strings.Contains(conflict.Message, tc.message) {
				t.Errorf("%s: %v, ждали ConflictError", tc.name, err)
			}
		case "notFound":
			if !errors.Is(err, repository.ErrNotFound) {
				t.Errorf("%s: %v, ждали ErrNotFound", tc.name, err)
			}
		}
		if tc.shortErr && (conflict == nil || !slices.Equal(conflict.Short, short.Short)) {
			t.Errorf("%s: нехватка %+v", tc.name, conflict)
		}
		if !tc.shortErr && conflict != nil && conflict.Short != nil {
			t.Errorf("%s: лишний Short %+v", tc.name, conflict.Short)
		}
		// Чужую передачу сервис может отсеять и сам (MarkingShipment), до репозитория: путь не проверяется.
		if reached := files.items != nil; tc.id == 7 && reached != tc.reached {
			t.Errorf("%s: до репозитория дошло %v, ждали %v", tc.name, reached, tc.reached)
		}
	}

	files := &editFiles{}
	got, err := NewService(nil, files, nil, nil).AddShipmentItems(t.Context(), 7, 1, []repository.MarkingShipmentItem{
		{FileID: 1, SourceRow: 5, Count: 2, FileName: "подделка", Name: "x", Article: "y", Sizes: "z", Status: repository.MarkingShipmentAccepted}})
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != 7 || got.CargoID != 0 || !got.CargoDeleted {
		t.Errorf("передача: %+v", got)
	}
	if len(files.items) != 1 || files.items[0].FileID != 1 || files.items[0].SourceRow != 5 || files.items[0].Count != 2 ||
		files.items[0].FileName != "Заказ" || files.items[0].Name != "Сапоги" || files.items[0].Article != "A5" || files.items[0].Sizes != "36-2" {
		t.Errorf("позиции в репозиторий: %+v", files.items)
	}
}

// Отзыв строк: rows пуст — ошибка проверки поля rows без репозитория; строки нет в передаче — ошибка проверки, передача
// или строка уже решена — ConflictError, нет или чужая — ErrNotFound. Удачный — передача в виде для клиента; передача
// удалена (deleted) — пустая передача.
func TestRecallShipmentRows(t *testing.T) {
	rows := []repository.MarkingShipmentRow{{FileID: 1, SourceRow: 5}}
	var validation *service.ValidationError
	files := &editFiles{}
	if _, deleted, err := NewService(nil, files, nil, nil).RecallShipmentRows(t.Context(), 7, 1, nil); !errors.As(err, &validation) ||
		validation.Field != "rows" || deleted || files.rows != nil {
		t.Errorf("пустой rows: %v, удалена %v, до репозитория %v", err, deleted, files.rows)
	}
	for _, tc := range []struct {
		name    string
		id      int64
		repoErr error
		want    string
	}{
		{"строки нет", 7, repository.ErrMarkingShipmentRowMissing, "validation"},
		{"передача решена", 7, repository.ErrMarkingShipmentDecided, "conflict"},
		{"строка решена", 7, repository.ErrMarkingShipmentRowDecided, "conflict"},
		{"чужая", 8, nil, "notFound"},
	} {
		_, deleted, err := NewService(nil, &editFiles{err: tc.repoErr}, nil, nil).RecallShipmentRows(t.Context(), tc.id, 1, rows)
		var validation *service.ValidationError
		var conflict *ConflictError
		switch {
		case deleted:
			t.Errorf("%s: удалена при ошибке %v", tc.name, err)
		case tc.want == "validation" && (!errors.As(err, &validation) || validation.Field != "rows"),
			tc.want == "conflict" && !errors.As(err, &conflict),
			tc.want == "notFound" && !errors.Is(err, repository.ErrNotFound):
			t.Errorf("%s: %v, ждали %s", tc.name, err, tc.want)
		}
	}

	files = &editFiles{}
	got, deleted, err := NewService(nil, files, nil, nil).RecallShipmentRows(t.Context(), 7, 1, rows)
	if err != nil || deleted || got.ID != 7 || got.CargoID != 0 || !slices.Equal(files.rows, rows) {
		t.Errorf("отзыв: %+v, удалена %v, %v, до репозитория %v", got, deleted, err, files.rows)
	}
	got, deleted, err = NewService(nil, &editFiles{deleted: true}, nil, nil).RecallShipmentRows(t.Context(), 7, 1, rows)
	if err != nil || !deleted || got.ID != 0 {
		t.Errorf("удалена: %+v, удалена %v, %v", got, deleted, err)
	}
}

// Количество строки не то, что видел логист (ErrMarkingShipmentRowChanged), — ConflictError «Клиент изменил количество
// в строке накладной» и при приёмке, и при отклонении; Count строк доходит до репозитория.
func TestDecideShipmentRowChanged(t *testing.T) {
	rows := []repository.MarkingShipmentRow{{FileID: 1, SourceRow: 5, Count: 2}}
	for name, decide := range map[string]func(*Service) error{
		"принять": func(s *Service) error {
			_, err := s.AcceptShipment(t.Context(), 7, 5, []AcceptRow{{MarkingShipmentRow: rows[0]}}, "")
			return err
		},
		"отклонить": func(s *Service) error { _, err := s.RejectShipment(t.Context(), 7, 5, rows, "брак"); return err },
	} {
		files := &editFiles{err: repository.ErrMarkingShipmentRowChanged}
		err := decide(NewService(nil, files, nil, nil))
		var conflict *ConflictError
		if !errors.As(err, &conflict) || conflict.Message != "Клиент изменил количество в строке накладной: обновите страницу" {
			t.Errorf("%s: %v", name, err)
		}
		if !slices.Equal(files.rows, rows) {
			t.Errorf("%s: до репозитория %+v", name, files.rows)
		}
	}
}

// boxFiles — waybillFiles, заказ 2 и передачи импортёру для коробок и недостачи: у строки 5 заказа 2 — 2 коробки, номер
// 4, «Пар в коробке» нет, коды D5-1…D5-5; у 6 — 2 коробки по 2 пары, номер 5, коды D6-1…D6-5 (один лишний). err — ответ
// записи; rows, count, missing, note — что дошло до репозитория (writes — сколько раз).
type boxFiles struct {
	waybillFiles
	importerShipments []repository.MarkingImporterShipment
	importerCodes     map[int64][]repository.MarkingCode
	err               error

	writes  int
	rows    []repository.MarkingShipmentRow
	count   int
	missing []repository.MarkingShipmentMissing
	note    string
}

func (r *boxFiles) MarkingFile(ctx context.Context, id int64) (repository.MarkingFile, error) {
	if id != 2 {
		return r.waybillFiles.MarkingFile(ctx, id)
	}
	return repository.MarkingFile{ID: id, Name: "второй.xlsx", TableRows: []byte(`[
		{"sourceRow":5,"boxNo":4,"cells":{"boxes":{"value":"2"}}},
		{"sourceRow":6,"boxNo":5,"cells":{"boxes":{"value":"2"},"pairsPerBox":{"value":"2"}}}]`)}, nil
}

func (r *boxFiles) MarkingRowsCodes(ctx context.Context, fileID int64, rows []int, cargoID int64) (map[int][]string, error) {
	if fileID != 2 {
		return r.waybillFiles.MarkingRowsCodes(ctx, fileID, rows, cargoID)
	}
	return map[int][]string{5: {"D5-1", "D5-2", "D5-3", "D5-4", "D5-5"}, 6: {"D6-1", "D6-2", "D6-3", "D6-4", "D6-5"}}, nil
}

func (r *boxFiles) AcceptMarkingShipmentMissing(_ context.Context, _, _ int64, rows []repository.MarkingShipmentRow, missing []repository.MarkingShipmentMissing, note string) error {
	r.writes, r.rows, r.missing, r.note = r.writes+1, rows, missing, note
	return r.err
}

func (r *boxFiles) UndoMarkingShipmentRows(_ context.Context, _, _ int64, rows []repository.MarkingShipmentRow) error {
	r.writes, r.rows = r.writes+1, rows
	return r.err
}

func (r *boxFiles) MarkingImporterShipment(_ context.Context, id int64) (repository.MarkingImporterShipment, error) {
	if id < 1 || id > int64(len(r.importerShipments)) {
		return repository.MarkingImporterShipment{}, repository.ErrNotFound
	}
	return r.importerShipments[id-1], nil
}

func (r *boxFiles) MarkingImporterShipmentCodes(_ context.Context, id int64) ([]repository.MarkingCode, error) {
	return r.importerCodes[id], nil
}

func (r *boxFiles) AcceptMarkingImporterShipment(_ context.Context, _, _ int64, count int, missing []repository.MarkingShipmentMissing, note string) error {
	r.writes, r.count, r.missing, r.note = r.writes+1, count, missing, note
	return r.err
}

func (r *boxFiles) RejectMarkingImporterShipment(_ context.Context, _, _ int64, count int, note string) error {
	r.writes, r.count, r.note = r.writes+1, count, note
	return r.err
}

func (r *boxFiles) RecallMarkingImporterShipmentRows(_ context.Context, _ int64, rows []repository.MarkingShipmentRow) ([]repository.MarkingRecalledShipment, error) {
	r.writes, r.rows = r.writes+1, rows
	return nil, r.err
}

// codesOf — коды codes строки row заказа file.
func codesOf(file int64, row int, codes ...string) []repository.MarkingCode {
	out := []repository.MarkingCode{}
	for _, code := range codes {
		out = append(out, repository.MarkingCode{FileID: file, SourceRow: row, Code: code})
	}
	return out
}

// newBoxFiles — передачи логисту 6: 1 — ждёт целиком (строка 5 заказа 1 — первые 3 кода из 6, строка 6 без кода коробки,
// обе строки заказа 2, позиция удалённого заказа 9), 2 — остальные 3 кода строки 5, 3 — чужая (логиста 7), 4 — принята,
// 5 — строка 5 заказа 1 принята, строка 5 заказа 2 ждёт, 6 — строка 5 заказа 1 целиком. Передачи импортёру 2: 1 — ждёт
// (строка 5 заказа 1 целиком и строка 6), 2 — чужая (импортёра 3), 3 — принята.
func newBoxFiles() *boxFiles {
	shipment := func(id, cargo int64, status, items string) repository.MarkingShipment {
		return repository.MarkingShipment{ID: id, Status: status, ClientID: 1, CargoID: cargo, Items: []byte(items)}
	}
	importer := func(id, importer int64, status string, count int, items string) repository.MarkingImporterShipment {
		return repository.MarkingImporterShipment{ID: id, Status: status, CargoID: 6, ImporterID: importer, CodeCount: count, Items: []byte(items)}
	}
	sent, accepted := repository.MarkingShipmentSent, repository.MarkingShipmentAccepted
	return &boxFiles{
		waybillFiles: waybillFiles{
			shipments: []repository.MarkingShipment{
				shipment(1, 6, sent, `[{"fileId":1,"sourceRow":5,"count":3,"status":"sent"},{"fileId":1,"sourceRow":6,"count":1,"status":"sent"},
					{"fileId":2,"sourceRow":5,"count":5,"status":"sent"},{"fileId":2,"sourceRow":6,"count":5,"status":"sent"},{"fileId":9,"sourceRow":5,"count":1,"status":"sent"}]`),
				shipment(2, 6, sent, `[{"fileId":1,"sourceRow":5,"count":3}]`),
				shipment(3, 7, sent, `[{"fileId":1,"sourceRow":5,"count":3,"status":"sent"}]`),
				shipment(4, 6, accepted, `[{"fileId":1,"sourceRow":5,"count":3,"status":"accepted"}]`),
				shipment(5, 6, sent, `[{"fileId":1,"sourceRow":5,"count":3,"status":"accepted"},{"fileId":2,"sourceRow":5,"count":5,"status":"sent"}]`),
				shipment(6, 6, sent, `[{"fileId":1,"sourceRow":5,"count":6,"status":"sent"}]`),
			},
			codes: map[int64][]repository.MarkingCode{
				1: slices.Concat(codesOf(1, 5, "C5-1", "C5-2", "C5-3"), codesOf(1, 6, "C6-1"), codesOf(2, 5, "D5-1", "D5-2", "D5-3", "D5-4", "D5-5"),
					codesOf(2, 6, "D6-1", "D6-2", "D6-3", "D6-4", "D6-5")),
				2: codesOf(1, 5, "C5-4", "C5-5", "C5-6"),
				3: codesOf(1, 5, "C5-1", "C5-2", "C5-3"),
				4: codesOf(1, 5, "C5-1", "C5-2", "C5-3"),
				5: slices.Concat(codesOf(1, 5, "C5-1", "C5-2", "C5-3"), codesOf(2, 5, "D5-1", "D5-2", "D5-3", "D5-4", "D5-5")),
				6: codesOf(1, 5, "C5-1", "C5-2", "C5-3", "C5-4", "C5-5", "C5-6"),
			},
		},
		importerShipments: []repository.MarkingImporterShipment{
			importer(1, 2, sent, 7, `[{"fileId":1,"sourceRow":6,"count":1},{"fileId":1,"sourceRow":5,"count":6}]`),
			importer(2, 3, sent, 3, `[{"fileId":1,"sourceRow":5,"count":3}]`),
			importer(3, 2, accepted, 3, `[{"fileId":1,"sourceRow":5,"count":3}]`),
		},
		importerCodes: map[int64][]repository.MarkingCode{
			1: slices.Concat(codesOf(1, 5, "C5-1", "C5-2", "C5-3", "C5-4", "C5-5", "C5-6"), codesOf(1, 6, "C6-1")),
			2: codesOf(1, 5, "C5-1", "C5-2", "C5-3"),
			3: codesOf(1, 5, "C5-1", "C5-2", "C5-3"),
		},
	}
}

// wantError — ошибка err: want — «notFound», «conflict: <текст>» или «<поле>: <текст>» ошибки проверки.
func wantError(t *testing.T, name string, err error, want string) {
	t.Helper()
	got := "нет ошибки"
	var validation *service.ValidationError
	var conflict *ConflictError
	switch {
	case errors.Is(err, repository.ErrNotFound):
		got = "notFound"
	case errors.As(err, &conflict):
		got = "conflict: " + conflict.Message
	case errors.As(err, &validation):
		got = validation.Field + ": " + validation.Message
	case err != nil:
		got = err.Error()
	}
	if got != want {
		t.Errorf("%s: %q, ждали %q", name, got, want)
	}
}

// Коробки ждущих строк передачи: коды — как на этикетках (по всем кодам строки, даже если она ушла двумя передачами),
// count — коды коробки в этой передаче; без «Пар в коробке» — поровну с округлением вверх, лишний код — в последней
// коробке; нет кода коробки или заказа — пусто. Решённые строки не показываются, чужая и несуществующая — ErrNotFound.
func TestShipmentBoxes(t *testing.T) {
	s := NewService(nil, newBoxFiles(), nil, nil)
	split := []ShipmentBox{{"3-003-001", 2}, {"3-003-002", 1}}
	noPairs := []ShipmentBox{{"4-002-001", 3}, {"4-002-002", 2}}
	for id, want := range map[int64][]ShipmentBoxRow{
		1: {{1, 5, split}, {1, 6, []ShipmentBox{}}, {2, 5, noPairs}, {2, 6, []ShipmentBox{{"5-002-001", 2}, {"5-002-002", 3}}}, {9, 5, []ShipmentBox{}}},
		2: {{1, 5, []ShipmentBox{{"3-003-002", 1}, {"3-003-003", 2}}}},
		4: {},
		5: {{2, 5, noPairs}},
	} {
		if got, err := s.ShipmentBoxes(t.Context(), id, 6); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("передача %d: %+v, %v; ждали %+v", id, got, err, want)
		}
	}
	for id, want := range map[int64][]ShipmentBoxRow{
		1: {{1, 6, []ShipmentBox{}}, {1, 5, []ShipmentBox{{"3-003-001", 2}, {"3-003-002", 2}, {"3-003-003", 2}}}},
		3: {},
	} {
		if got, err := s.ImporterShipmentBoxes(t.Context(), id, 2); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("передача импортёру %d: %+v, %v; ждали %+v", id, got, err, want)
		}
	}
	for _, id := range []int64{3, 99} {
		if got, err := s.ShipmentBoxes(t.Context(), id, 6); !errors.Is(err, repository.ErrNotFound) || got != nil {
			t.Errorf("чужая передача %d: %+v, %v", id, got, err)
		}
	}
	for _, id := range []int64{2, 99} {
		if got, err := s.ImporterShipmentBoxes(t.Context(), id, 2); !errors.Is(err, repository.ErrNotFound) || got != nil {
			t.Errorf("чужая передача импортёру %d: %+v, %v", id, got, err)
		}
	}
}

// Приёмка с недостачей: коробки — в коды именно этой передачи, по порядку и без повторов; Count строк — из передачи;
// причина — без пробелов по краям. Отказ с текстом и без записи: причины нет или длиннее 500, коробка неизвестна, из
// другой накладной или у строки нет кода коробки, не приехали все коробки, строка повторяется или её нет, решена,
// количество другое; чужая передача — ErrNotFound и для верной, и для неверной коробки. Изменилась до записи — ConflictError.
func TestAcceptShipmentMissing(t *testing.T) {
	row := func(file int64, source, count int, boxes ...string) AcceptRow {
		return AcceptRow{MarkingShipmentRow: repository.MarkingShipmentRow{FileID: file, SourceRow: source, Count: count}, MissingBoxes: boxes}
	}
	for _, tc := range []struct {
		name  string
		id    int64
		rows  []AcceptRow
		boxes []string
		codes []string
	}{
		{"первая накладная строки", 1, []AcceptRow{row(1, 5, 3, "3-003-002")}, []string{"3-003-002"}, []string{"C5-3"}},
		{"вторая накладная строки, та же коробка", 2, []AcceptRow{row(1, 5, 0, "3-003-002")}, []string{"3-003-002"}, []string{"C5-4"}},
		{"нет «Пар в коробке»", 1, []AcceptRow{row(2, 5, 5, "4-002-002")}, []string{"4-002-002"}, []string{"D5-4", "D5-5"}},
		{"последняя коробка с лишним кодом", 1, []AcceptRow{row(2, 6, 5, "5-002-002")}, []string{"5-002-002"}, []string{"D6-3", "D6-4", "D6-5"}},
		{"не по порядку и дважды", 6, []AcceptRow{row(1, 5, 6, "3-003-003", "3-003-001", "3-003-003")}, []string{"3-003-001", "3-003-003"}, []string{"C5-1", "C5-2", "C5-5", "C5-6"}},
	} {
		files := newBoxFiles()
		if _, err := NewService(nil, files, nil, nil).AcceptShipment(t.Context(), tc.id, 6, tc.rows, "  нет коробки "); err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		want := tc.rows[0]
		want.Count = map[int64]int{1: 3, 2: 5}[want.FileID]
		if tc.id == 6 {
			want.Count = 6
		}
		if files.writes != 1 || files.note != "нет коробки" || !slices.Equal(files.rows, []repository.MarkingShipmentRow{want.MarkingShipmentRow}) ||
			!reflect.DeepEqual(files.missing, []repository.MarkingShipmentMissing{{FileID: want.FileID, SourceRow: want.SourceRow, Boxes: tc.boxes, Codes: tc.codes}}) {
			t.Errorf("%s: до репозитория строки %+v, недостача %+v, причина %q", tc.name, files.rows, files.missing, files.note)
		}
	}

	// Строка с недостачей и строка целиком — вместе; ровно 500 знаков — можно.
	files := newBoxFiles()
	long := strings.Repeat("я", 500)
	if _, err := NewService(nil, files, nil, nil).AcceptShipment(t.Context(), 1, 6, []AcceptRow{row(1, 6, 0), row(1, 5, 3, "3-003-001")}, long); err != nil {
		t.Fatal(err)
	}
	if files.note != long || len(files.rows) != 2 || files.rows[0].SourceRow != 6 || files.rows[0].Count != 1 || len(files.missing) != 1 ||
		!slices.Equal(files.missing[0].Codes, []string{"C5-1", "C5-2"}) {
		t.Errorf("вместе: строки %+v, недостача %+v", files.rows, files.missing)
	}

	const noBox = "rows: Такой коробки нет в накладной: обновите страницу"
	for _, tc := range []struct {
		name string
		id   int64
		rows []AcceptRow
		note string
		want string
	}{
		{"нет причины", 1, []AcceptRow{row(1, 5, 3, "3-003-002")}, "", "note: Укажите причину: что не приехало"},
		{"причина из пробелов", 1, []AcceptRow{row(1, 5, 3, "3-003-002")}, " \n ", "note: Укажите причину: что не приехало"},
		{"причина 501", 1, []AcceptRow{row(1, 5, 3, "3-003-002")}, long + "я", "note: Причина длиннее 500 знаков"},
		{"неизвестная коробка", 1, []AcceptRow{row(1, 5, 3, "3-003-009")}, "нет", noBox},
		{"известная и неизвестная", 1, []AcceptRow{row(1, 5, 3, "3-003-002", "x")}, "нет", noBox},
		{"коробка другой накладной строки", 1, []AcceptRow{row(1, 5, 3, "3-003-003")}, "нет", noBox},
		{"коробка другой строки", 1, []AcceptRow{row(1, 5, 3, "4-002-001")}, "нет", noBox},
		{"у строки нет кода коробки", 1, []AcceptRow{row(1, 6, 1, "")}, "нет", noBox},
		{"все коробки", 1, []AcceptRow{row(1, 5, 3, "3-003-001", "3-003-002")}, "нет", "rows: Не приехала ни одна коробка строки: отклоните её"},
		{"строка дважды", 1, []AcceptRow{row(1, 5, 3, "3-003-001"), row(1, 5, 3, "3-003-002")}, "нет", "rows: Строка 5 повторяется"},
		{"строки нет", 1, []AcceptRow{row(1, 7, 0, "3-003-001")}, "нет", "rows: Такой строки нет в передаче: обновите страницу"},
		{"другое количество", 1, []AcceptRow{row(1, 5, 4, "3-003-002")}, "нет", "conflict: Клиент изменил количество в строке накладной: обновите страницу"},
		{"строка принята", 5, []AcceptRow{row(1, 5, 3, "3-003-002")}, "нет", "conflict: Строка уже принята или отклонена: обновите страницу"},
		{"передача принята", 4, []AcceptRow{row(1, 5, 3, "3-003-002")}, "нет", "conflict: Передачу уже приняли или отклонили: обновите страницу"},
		{"чужая", 3, []AcceptRow{row(1, 5, 3, "3-003-002")}, "нет", "notFound"},
		{"чужая, неизвестная коробка", 3, []AcceptRow{row(1, 5, 3, "x")}, "нет", "notFound"},
		{"нет такой", 99, []AcceptRow{row(1, 5, 3, "3-003-002")}, "нет", "notFound"},
	} {
		files := newBoxFiles()
		_, err := NewService(nil, files, nil, nil).AcceptShipment(t.Context(), tc.id, 6, tc.rows, tc.note)
		wantError(t, tc.name, err, tc.want)
		if files.writes != 0 {
			t.Errorf("%s: дошло до репозитория", tc.name)
		}
	}
	files = newBoxFiles()
	files.err = repository.ErrMarkingShipmentRowChanged
	_, err := NewService(nil, files, nil, nil).AcceptShipment(t.Context(), 1, 6, []AcceptRow{row(1, 5, 0, "3-003-002")}, "нет")
	wantError(t, "изменена до записи", err, "conflict: Клиент изменил количество в строке накладной: обновите страницу")
}

// Приёмка импортёром с недостачей: коробки строки или вся строка (boxes пуст, в том числе без кода коробки) — в коды;
// count — из передачи. Не приехало ничего, нет причины, неизвестная коробка, другое количество, решённая и чужая — отказ
// без записи. Без недостачи причина не нужна, count — как прислали.
func TestAcceptImporterShipmentMissing(t *testing.T) {
	missing := func(source int, boxes ...string) repository.MarkingShipmentMissing {
		return repository.MarkingShipmentMissing{FileID: 1, SourceRow: source, Boxes: boxes}
	}
	all := []string{"C5-1", "C5-2", "C5-3", "C5-4", "C5-5", "C5-6"}
	for _, tc := range []struct {
		name    string
		missing repository.MarkingShipmentMissing
		boxes   []string
		codes   []string
	}{
		{"часть коробок", missing(5, "3-003-003", "3-003-001"), []string{"3-003-001", "3-003-003"}, []string{"C5-1", "C5-2", "C5-5", "C5-6"}},
		{"все коробки строки", missing(5, "3-003-001", "3-003-002", "3-003-003"), []string{"3-003-001", "3-003-002", "3-003-003"}, all},
		{"вся строка", missing(5), nil, all},
		{"вся строка без кода коробки", missing(6), nil, []string{"C6-1"}},
	} {
		files := newBoxFiles()
		if _, err := NewService(nil, files, nil, nil).AcceptImporterShipment(t.Context(), 1, 2, 0, []repository.MarkingShipmentMissing{tc.missing}, " нет "); err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		if files.count != 7 || files.note != "нет" ||
			!reflect.DeepEqual(files.missing, []repository.MarkingShipmentMissing{{FileID: 1, SourceRow: tc.missing.SourceRow, Boxes: tc.boxes, Codes: tc.codes}}) {
			t.Errorf("%s: до репозитория %d, %+v, %q", tc.name, files.count, files.missing, files.note)
		}
	}
	files := newBoxFiles()
	if _, err := NewService(nil, files, nil, nil).AcceptImporterShipment(t.Context(), 1, 2, 7, nil, "лишняя"); err != nil || files.count != 7 || files.missing != nil || files.note != "" {
		t.Errorf("без недостачи: %v, %d, %+v, %q", err, files.count, files.missing, files.note)
	}

	for _, tc := range []struct {
		name    string
		id      int64
		count   int
		missing []repository.MarkingShipmentMissing
		note    string
		want    string
	}{
		{"нет причины", 1, 7, []repository.MarkingShipmentMissing{missing(6)}, " ", "note: Укажите причину: что не приехало"},
		{"причина 501", 1, 7, []repository.MarkingShipmentMissing{missing(6)}, strings.Repeat("я", 501), "note: Причина длиннее 500 знаков"},
		{"не приехало ничего", 1, 7, []repository.MarkingShipmentMissing{missing(6), missing(5)}, "нет", "rows: Не приехала ни одна коробка: отклоните передачу"},
		{"неизвестная коробка", 1, 7, []repository.MarkingShipmentMissing{missing(5, "x")}, "нет", "rows: Такой коробки нет в накладной: обновите страницу"},
		{"строки нет", 1, 7, []repository.MarkingShipmentMissing{missing(7)}, "нет", "rows: Такой коробки нет в накладной: обновите страницу"},
		{"строка дважды", 1, 7, []repository.MarkingShipmentMissing{missing(5), missing(5, "3-003-001")}, "нет", "rows: Строка 5 повторяется"},
		{"другое количество", 1, 6, []repository.MarkingShipmentMissing{missing(6)}, "нет", "conflict: Логистика изменила передачу: обновите страницу"},
		{"уже принята", 3, 3, []repository.MarkingShipmentMissing{missing(5, "3-003-001")}, "нет", "conflict: Передачу уже приняли или отклонили: обновите страницу"},
		{"чужая", 2, 3, []repository.MarkingShipmentMissing{missing(5, "3-003-001")}, "нет", "notFound"},
		{"чужая, неизвестная коробка", 2, 3, []repository.MarkingShipmentMissing{missing(5, "x")}, "нет", "notFound"},
	} {
		files := newBoxFiles()
		_, err := NewService(nil, files, nil, nil).AcceptImporterShipment(t.Context(), tc.id, 2, tc.count, tc.missing, tc.note)
		wantError(t, tc.name, err, tc.want)
		if files.writes != 0 {
			t.Errorf("%s: дошло до репозитория", tc.name)
		}
	}
}

// Отмена приёмки и возврат от импортёра: rows пуст или больше MaxRows — ошибка проверки без репозитория; ответы
// репозитория — ошибками с текстом для логиста. Импортёр: count отказа доходит до репозитория, передача изменилась —
// ConflictError.
func TestUndoAndRecallRows(t *testing.T) {
	rows := []repository.MarkingShipmentRow{{FileID: 1, SourceRow: 5}}
	undo := func(files *boxFiles, rows []repository.MarkingShipmentRow) error {
		_, err := NewService(nil, files, nil, nil).UndoShipmentRows(t.Context(), 4, 6, rows)
		return err
	}
	recall := func(files *boxFiles, rows []repository.MarkingShipmentRow) error {
		return NewService(nil, files, nil, nil).RecallImporterRows(t.Context(), 6, rows)
	}
	for name, call := range map[string]func(*boxFiles, []repository.MarkingShipmentRow) error{"отмена": undo, "возврат": recall} {
		files := newBoxFiles()
		wantError(t, name+", пусто", call(files, nil), "rows: Выберите строки")
		wantError(t, name+", много", call(files, make([]repository.MarkingShipmentRow, MaxRows+1)), "rows: Слишком много строк за раз: больше "+strconv.Itoa(MaxRows))
		if files.writes != 0 {
			t.Errorf("%s: дошло до репозитория", name)
		}
		if err := call(files, rows); err != nil || files.writes != 1 || !slices.Equal(files.rows, rows) {
			t.Errorf("%s: %v, до репозитория %+v", name, err, files.rows)
		}
	}
	for _, tc := range []struct {
		name string
		call func(*boxFiles, []repository.MarkingShipmentRow) error
		err  error
		want string
	}{
		{"отмена, не принята", undo, repository.ErrMarkingShipmentRowNotAccepted, "conflict: Строка не принята: обновите страницу"},
		{"отмена, у импортёра", undo, repository.ErrMarkingShipmentRowAtImporter, "conflict: Коды строки уже у импортёра: приёмку отменить нельзя. Если он их ещё не принял — сначала верните их от импортёра"},
		{"отмена, строки нет", undo, repository.ErrMarkingShipmentRowMissing, "rows: Такой строки нет в передаче: обновите страницу"},
		{"отмена, чужая", undo, repository.ErrNotFound, "notFound"},
		{"возврат, решена", recall, repository.ErrMarkingShipmentDecided, "conflict: Импортёр уже принял или отклонил эту передачу: обновите страницу"},
	} {
		files := newBoxFiles()
		files.err = tc.err
		wantError(t, tc.name, tc.call(files, rows), tc.want)
	}

	files := newBoxFiles()
	files.err = repository.ErrMarkingShipmentRowChanged
	_, err := NewService(nil, files, nil, nil).RejectImporterShipment(t.Context(), 1, 2, 6, " брак ")
	wantError(t, "отказ импортёра", err, "conflict: Логистика изменила передачу: обновите страницу")
	if files.count != 6 || files.note != "брак" {
		t.Errorf("отказ импортёра: до репозитория %d, %q", files.count, files.note)
	}
}

// Накладная с недостачей: «Изменено» — когда клиент менял строки (UTC+5); «Принято» — приехавшее, «Коробок» — вместе с
// не приехавшими, «Причина отказа» — коды коробок и причина; статус — «приехали не все коробки», с отклонёнными
// строками — и их число, пока ждут остальные — «Принимается»; лист «Коды» — без не приехавших.
func TestShipmentWaybillMissing(t *testing.T) {
	created := time.Date(2026, 12, 17, 20, 30, 0, 0, time.UTC)
	changed := time.Date(2026, 12, 18, 3, 15, 0, 0, time.UTC)
	decided := time.Date(2026, 12, 18, 4, 0, 0, 0, time.UTC)
	short := `{"fileId":1,"fileName":"заказ.xlsx","sourceRow":5,"name":"Сапоги","article":"A5","sizes":"36-2","count":6,"status":"accepted",
		"note":"осталось на складе","missing":4,"missingBoxes":["3-003-001","3-003-003"]}`
	shipment := func(id int64, status string, items string) repository.MarkingShipment {
		out := repository.MarkingShipment{ID: id, Status: status, ClientID: 1, ClientName: "ТОО Клиент", CargoID: 6, CargoName: "Логистика Восток",
			CreatedAt: created, ChangedAt: &changed, Items: []byte(items)}
		if status != repository.MarkingShipmentSent {
			out.DecidedAt = &decided
		}
		return out
	}
	files := &waybillFiles{
		shipments: []repository.MarkingShipment{
			shipment(1, repository.MarkingShipmentAccepted, `[`+short+`]`),
			shipment(2, repository.MarkingShipmentAccepted, `[`+short+`,{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"article":"A6","count":1,"status":"rejected","note":"брак"}]`),
			shipment(3, repository.MarkingShipmentSent, `[`+short+`,{"fileId":1,"fileName":"заказ.xlsx","sourceRow":6,"article":"A6","count":1,"status":"sent"}]`),
		},
		codes: map[int64][]repository.MarkingCode{
			1: codesOf(1, 5, "C5-3", "C5-4"),
			2: codesOf(1, 5, "C5-3", "C5-4"),
			3: slices.Concat(codesOf(1, 5, "C5-3", "C5-4"), codesOf(1, 6, "C6-1")),
		},
	}
	columns := []string{"№", "Заказ", "Код коробки", "Коробок", "Артикул", "Наименование", "Размеры", "Кодов", "Принято", "Причина отказа"}
	line := []string{"1", "заказ.xlsx", "3-003", "3", "A5", "Сапоги", "36-2", "6", "2", "Не приехали: 3-003-001, 3-003-003. осталось на складе"}
	codes := [][]string{{"Заказ", "Код коробки", "Артикул", "Код маркировки"}, {"заказ.xlsx", "3-003-002", "A5", "C5-3"}, {"заказ.xlsx", "3-003-002", "A5", "C5-4"}}
	dates := [][]string{{"Отправлено", "18.12.2026 01:30"}, {"Изменено", "18.12.2026 08:15"}}
	accepted := append(slices.Clone(dates), []string{"Принято", "18.12.2026 09:00"})
	for _, tc := range []struct {
		id     int64
		status string
		dates  [][]string
		table  [][]string
		codes  [][]string
	}{
		{1, "Принято частично: приехали не все коробки", accepted,
			[][]string{line, {"Итого", "", "", "3", "", "", "", "6", "2"}}, codes},
		{2, "Принято частично: отклонено 1, приехали не все коробки", accepted,
			[][]string{line, {"2", "заказ.xlsx", "", "1", "A6", "", "", "1", "0", "брак"}, {"Итого", "", "", "4", "", "", "", "7", "2"}}, codes},
		{3, "Принимается: решено 1 из 2", dates,
			[][]string{line, {"2", "заказ.xlsx", "", "1", "A6", "", "", "1"}, {"Итого", "", "", "4", "", "", "", "7", "2"}},
			append(slices.Clone(codes), []string{"заказ.xlsx", "", "A6", "C6-1"})},
	} {
		body, _, err := NewService(nil, files, nil, nil).ShipmentWaybillXLSX(t.Context(), tc.id, 1)
		if err != nil {
			t.Fatalf("%d: %v", tc.id, err)
		}
		_, rows := waybillRows(t, body)
		want := slices.Concat([][]string{{"Накладная № " + strconv.FormatInt(tc.id, 10) + " от 18.12.2026"}, {"Отправитель", "ТОО Клиент"},
			{"Получатель (логистика)", "Логистика Восток"}, {"Статус", tc.status}}, tc.dates, [][]string{nil, columns}, tc.table)
		if !sameRows(rows["Накладная"], want) {
			t.Errorf("%d: накладная\n%q\nждали\n%q", tc.id, rows["Накладная"], want)
		}
		if !sameRows(rows["Коды"], tc.codes) {
			t.Errorf("%d: коды\n%q\nждали\n%q", tc.id, rows["Коды"], tc.codes)
		}
	}
}

// recallFiles — накладные клиенту импортёра 20: 1 — его заказ 8, 2 — заказ 2, который он только ведёт, 3 — свой 8 и
// чужой 2, 4 — удалённый заказ 99, 5 — накладная другого импортёра; recalled — что отозвано.
type recallFiles struct {
	actFiles
	recalled *[]int64
}

func (r recallFiles) MarkingClientShipment(_ context.Context, id int64) (repository.MarkingClientShipment, error) {
	files, ok := map[int64][]int64{1: {8}, 2: {2}, 3: {8, 2}, 4: {99}, 5: {8}}[id]
	if !ok {
		return repository.MarkingClientShipment{}, repository.ErrNotFound
	}
	items := make([]repository.MarkingShipmentItem, len(files))
	for i, file := range files {
		items[i] = repository.MarkingShipmentItem{FileID: file, SourceRow: 5, Count: 2}
	}
	encoded, err := json.Marshal(items)
	shipment := repository.MarkingClientShipment{ID: id, ImporterID: 20, Items: encoded}
	if id == 5 {
		shipment.ImporterID = 30
	}
	return shipment, err
}

func (r recallFiles) RecallMarkingClientShipment(_ context.Context, id, _ int64) error {
	*r.recalled = append(*r.recalled, id)
	return nil
}

// Накладную клиенту импортёр отзывает только по заказам, которые создал сам: заказ, который он лишь ведёт (хоть один в
// накладной) или которого уже нет, — ForbiddenError без отзыва; чужая накладная и несуществующая — ErrNotFound. Администратору за
// отключённого импортёра заказы не важны: отзывает любую его накладную, но не чужую.
func TestRecallClientShipmentOnlyOwnOrders(t *testing.T) {
	const importer = 20
	id := func(n int64) *int64 { return &n }
	var recalled []int64
	s := NewService(nil, recallFiles{recalled: &recalled, actFiles: actFiles{orders: map[int64]repository.MarkingAccess{
		8: {Owner: importer, OwnerRole: repository.RoleImporter, Holder: id(50)},
		2: {Owner: 30, OwnerRole: repository.RoleClient, Sent: true, Holder: id(30), Assignee: id(importer)},
	}}}, nil, nil)
	for _, tc := range []struct {
		name     string
		shipment int64
		admin    bool
		code     int
	}{
		{"свой заказ", 1, false, 0},
		{"заказ только ведёт", 2, false, 403},
		{"свой и чужой в одной накладной", 3, false, 403},
		{"заказ удалён", 4, false, 403},
		{"накладная другого импортёра", 5, false, 404},
		{"нет накладной", 9, false, 404},
		{"администратор: свой заказ импортёра", 1, true, 0},
		{"администратор: заказ клиента", 2, true, 0},
		{"администратор: свой и чужой в одной накладной", 3, true, 0},
		{"администратор: заказ удалён", 4, true, 0},
		{"администратор: накладная другого импортёра", 5, true, 404},
		{"администратор: нет накладной", 9, true, 404},
	} {
		if err := s.RecallClientShipment(t.Context(), tc.shipment, importer, tc.admin); actCode(err) != tc.code {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	if !slices.Equal(recalled, []int64{1, 1, 2, 3, 4}) {
		t.Errorf("отозваны %v, ждали импортёром 1, администратором 1–4", recalled)
	}
}

// ruleRowsFiles — заказ 1 (kindFiles) и накладные 1 с позициями items: импортёру 2 и клиенту 9.
type ruleRowsFiles struct {
	*kindFiles
	items repository.JSON
}

func (r ruleRowsFiles) MarkingImporterShipment(_ context.Context, id int64) (repository.MarkingImporterShipment, error) {
	return repository.MarkingImporterShipment{ID: id, ImporterID: 2, Items: r.items}, nil
}

func (r ruleRowsFiles) MarkingClientShipment(_ context.Context, id int64) (repository.MarkingClientShipment, error) {
	return repository.MarkingClientShipment{ID: id, ClientID: 9, Items: r.items}, nil
}

// Поля правила в накладной импортёру — по текущему правилу, хотя в таблице заказа старые или пустые; непустая правка
// человека остаётся; части документа — у документа из правила (и добавленного), у вписанного вручную — нет. «Заполнить
// по правилу» не нажимали — пусто. Клиенту полей правила нет.
func TestShipmentRowsRule(t *testing.T) {
	human := func(value string) Cell { return Cell{Value: value, Status: StatusOK, By: ByHuman} }
	row := func(source int, cells map[string]Cell) Row {
		row := ruleRow("Кожа", "Ботинки", "Женский", "Нет", women36to41)
		row.SourceRow = source
		for key, cell := range cells {
			row.Cells[key] = cell
		}
		return row
	}
	svc, files := kindService(t, []Row{
		row(5, map[string]Cell{"tnved": byRule("36–41: 1111111111"), "document": byRule("Декларация старая")}),
		row(6, nil),
		row(7, map[string]Cell{"tnved": human("36–41: 2222222222"), "document": human("Сертификат вручную")}),
		row(8, map[string]Cell{"document": human("Сертификат № 2, до 02.01.2027")}),
	}, nil, sonnet(nil), &fakeModel{name: "second"})
	svc.files = ruleRowsFiles{files, repository.JSON(`[{"fileId":1,"sourceRow":5,"count":1},{"fileId":1,"sourceRow":6,"count":1},{"fileId":1,"sourceRow":7,"count":1},{"fileId":1,"sourceRow":8,"count":1}]`)}
	current := RuleDocument{Kind: "Декларация", Number: "№ 1", From: "2026-01-15", To: "2027-01-15"}
	second := RuleDocument{Kind: "Сертификат", Number: "№ 2", To: "2027-01-02"}
	rules := defaultRules()
	rules.Groups[0].Small, rules.Groups[0].Women = "3333333333", "4444444444"
	rules.Adult.Document, rules.AdultMore = current, []RuleProfile{{Document: second}}
	if _, err := svc.SaveRules(t.Context(), rules, 5); err != nil {
		t.Fatal(err)
	}

	const tnved, document = "36–37: 3333333333; 38–41: 4444444444", "Декларация № 1, 15.01.2026 – 15.01.2027"
	manual := ShipmentRule{Tnved: "36–41: 2222222222", Document: "Сертификат вручную"}
	now := time.Now()
	for _, tc := range []struct {
		name    string
		applied *time.Time
		want    map[int]ShipmentRule
	}{
		{"правило применено", &now, map[int]ShipmentRule{5: {tnved, document, &current}, 6: {tnved, document, &current}, 7: manual,
			8: {tnved, "Сертификат № 2, до 02.01.2027", &second}}},
		{"правило не применяли", nil, map[int]ShipmentRule{5: {}, 6: {}, 7: manual, 8: {"", "Сертификат № 2, до 02.01.2027", &second}}},
	} {
		files.file.RulesAppliedAt = tc.applied
		table, err := svc.ImporterShipmentRows(t.Context(), 1, 2)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got := map[int]ShipmentRule{}
		for _, row := range table.Rows {
			if row.Rule == nil {
				t.Fatalf("%s, строка %d: нет rule", tc.name, row.SourceRow)
			}
			got[row.SourceRow] = *row.Rule
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %+v, ждали %+v", tc.name, got, tc.want)
		}

		table, err = svc.ClientShipmentRows(t.Context(), 1, 9)
		if err != nil || len(table.Rows) != 4 {
			t.Fatalf("%s, клиент: %+v, %v", tc.name, table, err)
		}
		encoded, err := json.Marshal(table)
		if err != nil || table.Rows[0].Rule != nil || strings.Contains(string(encoded), `"rule"`) {
			t.Errorf("%s, клиент: %s, %v", tc.name, encoded, err)
		}
	}
}
