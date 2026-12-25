package marking

import (
	"context"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// handoverDetails — правильный акт для клиентов 3 и 5: покупатели — не по порядку id.
func handoverDetails() *HandoverDetails {
	return &HandoverDetails{SellerBin: "123456789012", OperationType: "Реализация", PaperNumber: "А-17", PaperDate: "2026-12-25",
		Buyers: []HandoverBuyer{{ClientID: 5, Bin: "555555555555"}, {ClientID: 3, Bin: "333333333333"}}}
}

func TestHandoverDetailsValidate(t *testing.T) {
	clients := []repository.MarkingOrderClient{{ID: 3, Name: "Алия"}, {ID: 5, Name: "Клиент"}}
	const (
		seller    = "details.sellerBin: ИИН/БИН продавца — 12 цифр"
		operation = "details.operationType: Выберите тип операции"
		date      = "details.paperDate: Дата бумажного документа указана неверно"
		buyers    = "details.buyers: Покупатели в заказах изменились: обновите страницу"
	)
	for _, tc := range []struct {
		name   string
		change func(*HandoverDetails)
		want   string // "" — ошибки нет
	}{
		{"правильный", func(*HandoverDetails) {}, ""},
		{"без бумажного документа", func(d *HandoverDetails) { d.PaperNumber, d.PaperDate = "", "" }, ""},
		{"номер документа, 200 знаков", func(d *HandoverDetails) { d.PaperNumber = strings.Repeat("я", 200) }, ""},

		{"продавец пуст", func(d *HandoverDetails) { d.SellerBin = "" }, seller},
		{"продавец, 11 цифр", func(d *HandoverDetails) { d.SellerBin = "12345678901" }, seller},
		{"продавец, 13 цифр", func(d *HandoverDetails) { d.SellerBin = "1234567890123" }, seller},
		{"продавец, буква", func(d *HandoverDetails) { d.SellerBin = "12345678901O" }, seller},
		{"операция пуста", func(d *HandoverDetails) { d.OperationType = "" }, operation},
		{"операция не из списка", func(d *HandoverDetails) { d.OperationType = "Возврат" }, operation},
		{"номер документа, 201 знак", func(d *HandoverDetails) { d.PaperNumber = strings.Repeat("я", 201) },
			"details.paperNumber: Номер бумажного документа длиннее 200 символов"},
		{"номер документа, непечатаемый", func(d *HandoverDetails) { d.PaperNumber = "А\x0017" },
			"details.paperNumber: В номере бумажного документа есть непечатаемые символы"},
		{"дата не ISO", func(d *HandoverDetails) { d.PaperDate = "25.12.2026" }, date},
		{"дата, нет такого дня", func(d *HandoverDetails) { d.PaperDate = "2026-02-30" }, date},
		{"дата, год 0026", func(d *HandoverDetails) { d.PaperDate = "0026-12-25" }, date},
		{"покупателя не хватает", func(d *HandoverDetails) { d.Buyers = d.Buyers[:1] }, buyers},
		{"покупатель лишний", func(d *HandoverDetails) {
			d.Buyers = append(d.Buyers, HandoverBuyer{ClientID: 9, Bin: "999999999999"})
		}, buyers},
		{"покупатель повторён", func(d *HandoverDetails) { d.Buyers = append(d.Buyers, d.Buyers[0]) }, buyers},
		// Номер в пути — как в запросе, а не после сортировки по клиенту.
		{"покупатель 0 без ИИН/БИН", func(d *HandoverDetails) { d.Buyers[0].Bin = "" }, "details.buyers.0.bin: ИИН/БИН покупателя — 12 цифр"},
		{"покупатель 1, 11 цифр", func(d *HandoverDetails) { d.Buyers[1].Bin = "33333333333" }, "details.buyers.1.bin: ИИН/БИН покупателя — 12 цифр"},
	} {
		details := handoverDetails()
		tc.change(details)
		err := details.validate(clients)
		if tc.want != "" {
			wantError(t, tc.name, err, tc.want)
		} else if err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
}

// Пробелы убраны, имена — из базы, а не присланные, покупатели — по id клиента; заказы без клиентов — buyers [], не null.
func TestHandoverDetailsValidateNormalizes(t *testing.T) {
	details := &HandoverDetails{SellerBin: " 123456789012\n", OperationType: "\tРеализация ", PaperNumber: " А\u00a0 17 ", PaperDate: " 2026-12-25 ",
		Buyers: []HandoverBuyer{{ClientID: 5, Name: "подмена", Bin: " 555555555555 "}, {ClientID: 3, Bin: "333333333333\t"}}}
	want := &HandoverDetails{SellerBin: "123456789012", OperationType: "Реализация", PaperNumber: "А 17", PaperDate: "2026-12-25",
		Buyers: []HandoverBuyer{{ClientID: 3, Name: "Алия", Bin: "333333333333"}, {ClientID: 5, Name: "Клиент", Bin: "555555555555"}}}
	err := details.validate([]repository.MarkingOrderClient{{ID: 3, Name: "Алия"}, {ID: 5, Name: "Клиент"}})
	if err != nil || !reflect.DeepEqual(details, want) {
		t.Errorf("%v: %+v, ждали %+v", err, details, want)
	}

	none := handoverDetails()
	none.Buyers = nil
	if err := none.validate(nil); err != nil || none.Buyers == nil || len(none.Buyers) != 0 {
		t.Errorf("без клиентов: %v, buyers %#v", err, none.Buyers)
	}
}

// handoverFiles — operationFiles со складом импортёра stock и клиентами заказов clients; createErr — отказ записи.
type handoverFiles struct {
	operationFiles
	stock     []repository.MarkingImporterStockRow
	clients   map[int64]repository.MarkingOrderClient // заказ → клиент
	createErr error
}

func (r *handoverFiles) MarkingImporterStock(context.Context, int64) ([]repository.MarkingImporterStockRow, error) {
	return slices.Clone(r.stock), nil
}

func (r *handoverFiles) MarkingOrderClients(_ context.Context, fileIDs []int64) ([]repository.MarkingOrderClient, error) {
	found := map[int64]repository.MarkingOrderClient{}
	for _, id := range fileIDs {
		if client, ok := r.clients[id]; ok {
			found[client.ID] = client
		}
	}
	var clients []repository.MarkingOrderClient
	for _, id := range slices.Sorted(maps.Keys(found)) {
		clients = append(clients, found[id])
	}
	return clients, nil
}

func (r *handoverFiles) CreateMarkingImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []repository.MarkingShipmentItem, details repository.JSON) (int64, error) {
	if r.createErr != nil {
		return 0, r.createErr
	}
	return r.operationFiles.CreateMarkingImporterOperation(ctx, importerID, kind, shipmentID, requestKey, items, details)
}

// handoverService — у импортёра на складе строка 5 заказов 1 (клиент 5) и 2 (клиент 3); заказ 9 чужой, его клиент — 7.
func handoverService() (*handoverFiles, *Service) {
	files := &handoverFiles{
		stock: []repository.MarkingImporterStockRow{{FileID: 2, SourceRow: 5, Circulated: 10}, {FileID: 1, SourceRow: 5, Circulated: 10}},
		clients: map[int64]repository.MarkingOrderClient{1: {ID: 5, Name: "Клиент"}, 2: {ID: 3, Name: "Алия"},
			9: {ID: 7, Name: "Чужой клиент"}},
	}
	return files, NewService(nil, files, nil, nil)
}

// ownItems — позиции обоих своих заказов.
func ownItems() []repository.MarkingShipmentItem {
	return []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 2}, {FileID: 2, SourceRow: 5, Count: 1}}
}

// Акт сохраняется с операцией (имена из базы); повтор по ключу возвращает ту же операцию с прежним актом, даже если в
// присланном другие ИИН/БИН.
func TestCreateImporterOperationHandover(t *testing.T) {
	const importer = 2
	files, s := handoverService()
	key := "k1"
	operation, created, err := s.CreateImporterOperation(t.Context(), importer, repository.MarkingOperationHandover, 0, &key, ownItems(), nil, handoverDetails())
	if err != nil || !created || len(files.operations) != 1 {
		t.Fatalf("передача: %+v, %v, %v", operation, created, err)
	}
	const want = `{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"А-17","paperDate":"2026-12-25",` +
		`"buyers":[{"clientId":3,"name":"Алия","bin":"333333333333"},{"clientId":5,"name":"Клиент","bin":"555555555555"}]}`
	if got := string(files.operations[0].Details); got != want {
		t.Errorf("записано %s, ждали %s", got, want)
	}

	other := handoverDetails()
	other.SellerBin = "999999999999"
	again, created, err := s.CreateImporterOperation(t.Context(), importer, repository.MarkingOperationHandover, 0, &key, ownItems(), nil, other)
	if err != nil || created || again.ID != operation.ID || string(again.Details) != want || len(files.operations) != 1 {
		t.Errorf("повтор по ключу: %+v, %v, %v", again, created, err)
	}
}

// Отказ — нехватка кодов или неверный акт — ничего не записывает.
func TestCreateImporterOperationHandoverRefused(t *testing.T) {
	files, s := handoverService()
	wrong := handoverDetails()
	wrong.Buyers[0].Bin = "1"
	_, _, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, wrong)
	wantError(t, "неверный акт", err, "details.buyers.0.bin: ИИН/БИН покупателя — 12 цифр")

	files.createErr = &repository.MarkingStockShortError{Short: []repository.MarkingStockShort{{FileID: 1, SourceRow: 5, Stock: 1}}}
	_, created, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, handoverDetails())
	wantError(t, "нехватка", err, "conflict: Введённых в оборот кодов меньше, чем вы передаёте")
	if created || len(files.operations) != 0 {
		t.Errorf("отказ: создано %v, операции %+v", created, files.operations)
	}
}

// Клиент чужого заказа (9) покупателем не ждётся: акт со своими клиентами проверку проходит — отказывает уже нехватка
// кодов; с клиентом чужого заказа — тот же отказ, что с лишним покупателем.
func TestCreateImporterOperationHandoverForeignRow(t *testing.T) {
	files, s := handoverService()
	files.createErr = &repository.MarkingStockShortError{Short: []repository.MarkingStockShort{{FileID: 9, SourceRow: 5}}}
	items := func() []repository.MarkingShipmentItem {
		return append(ownItems(), repository.MarkingShipmentItem{FileID: 9, SourceRow: 5, Count: 1})
	}
	_, _, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, items(), nil, handoverDetails())
	wantError(t, "без клиента чужого заказа", err, "conflict: Введённых в оборот кодов меньше, чем вы передаёте")

	for name, client := range map[string]int64{"клиент чужого заказа": 7, "выдуманный": 999} {
		act := handoverDetails()
		act.Buyers = append(act.Buyers, HandoverBuyer{ClientID: client, Bin: "777777777777"})
		_, _, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, items(), nil, act)
		wantError(t, name, err, "details.buyers: Покупатели в заказах изменились: обновите страницу")
	}
}
