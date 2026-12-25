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
		err := details.validate(clients, nil)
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
	err := details.validate([]repository.MarkingOrderClient{{ID: 3, Name: "Алия"}, {ID: 5, Name: "Клиент"}}, nil)
	if err != nil || !reflect.DeepEqual(details, want) {
		t.Errorf("%v: %+v, ждали %+v", err, details, want)
	}

	none := handoverDetails()
	none.Buyers = nil
	if err := none.validate(nil, nil); err != nil || none.Buyers == nil || len(none.Buyers) != 0 {
		t.Errorf("без клиентов: %v, buyers %#v", err, none.Buyers)
	}
}

// Переадресация: группа покупателя — orderClientId, и группы ровно совпадают с клиентами заказов (3 и 5); покупатель вместо
// клиента заказа — только из действующих (3, 7 и 8; клиент заказа 5 отключён — на его собственные строки это не влияет);
// ИИН/БИН одного покупателя — один. Номер в поле — как в запросе.
func TestHandoverDetailsValidateRedirect(t *testing.T) {
	clients := []repository.MarkingOrderClient{{ID: 3, Name: "Алия"}, {ID: 5, Name: "Клиент"}}
	active := []repository.MarkingClient{{ID: 3, Name: "Алия"}, {ID: 7, Name: "Тест Клиент"}, {ID: 8, Name: "Другой Клиент"}}
	const (
		bin, bin2 = "123456789012", "987654321001"
		buyers    = "details.buyers: Покупатели в заказах изменились: обновите страницу"
		notActive = "Выберите действующего клиента"
		wrongBin  = "ИИН/БИН покупателя — 12 цифр"
		otherBin  = "У одного покупателя ИИН/БИН должен быть один"
	)
	own3, own5 := HandoverBuyer{ClientID: 3, Bin: bin}, HandoverBuyer{ClientID: 5, Bin: bin2}
	to := func(client, order int64, bin string) HandoverBuyer {
		return HandoverBuyer{ClientID: client, OrderClientID: order, Bin: bin}
	}
	for _, tc := range []struct {
		name   string
		buyers []HandoverBuyer
		want   string // "" — ошибки нет
	}{
		{"одна переадресация", []HandoverBuyer{to(7, 5, bin2), own3}, ""},
		{"обе разным", []HandoverBuyer{to(7, 5, bin2), to(8, 3, bin)}, ""},
		{"обе одному, ИИН/БИН один", []HandoverBuyer{to(7, 5, bin2), to(7, 3, bin2)}, ""},
		{"клиенту другого заказа, ИИН/БИН один", []HandoverBuyer{own3, to(3, 5, bin)}, ""},
		{"сам себе, отключённый", []HandoverBuyer{to(5, 5, bin2), own3}, ""},

		{"лишний", []HandoverBuyer{own3, own5, to(7, 9, bin)}, buyers},
		{"не хватает", []HandoverBuyer{to(7, 5, bin)}, buyers},
		{"вместо клиента не названного заказа", []HandoverBuyer{own3, to(5, 9, bin)}, buyers},
		{"покупатель без orderClientId", []HandoverBuyer{own3, {ClientID: 7, Bin: bin}}, buyers},
		{"клиент заказа дважды: сам и переадресован", []HandoverBuyer{own3, own5, to(7, 5, bin)}, buyers},
		{"клиент заказа переадресован двоим", []HandoverBuyer{own3, to(7, 5, bin), to(8, 5, bin2)}, buyers},
		{"группы и покупатель неверны", []HandoverBuyer{to(99, 5, bin)}, buyers},

		{"не действующий", []HandoverBuyer{to(99, 5, bin2), own3}, "details.buyers.0.clientId: " + notActive},
		{"не действующий, второй", []HandoverBuyer{own5, to(99, 3, bin2)}, "details.buyers.1.clientId: " + notActive},
		{"отключённый клиент другого заказа", []HandoverBuyer{own5, to(5, 3, bin2)}, "details.buyers.1.clientId: " + notActive},
		{"покупатель не указан", []HandoverBuyer{to(0, 5, bin2), own3}, "details.buyers.0.clientId: " + notActive},

		{"ИИН/БИН пуст", []HandoverBuyer{own3, to(7, 5, "")}, "details.buyers.1.bin: " + wrongBin},
		{"ИИН/БИН, 11 цифр", []HandoverBuyer{to(7, 5, bin[:11]), own3}, "details.buyers.0.bin: " + wrongBin},
		{"обе одному, ИИН/БИН разные", []HandoverBuyer{to(7, 5, bin2), to(7, 3, bin)}, "details.buyers.1.bin: " + otherBin},
		{"клиенту другого заказа, ИИН/БИН разные", []HandoverBuyer{own3, to(3, 5, bin2)}, "details.buyers.1.bin: " + otherBin},
	} {
		details := handoverDetails()
		details.Buyers = tc.buyers
		err := details.validate(clients, active)
		if tc.want != "" {
			wantError(t, tc.name, err, tc.want)
		} else if err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
}

// handoverFiles — operationFiles со складом импортёра stock, клиентами заказов clients и действующими клиентами active;
// createErr — отказ записи; redirect — переадресация последней записи.
type handoverFiles struct {
	operationFiles
	stock     []repository.MarkingImporterStockRow
	clients   map[int64]repository.MarkingOrderClient // заказ → клиент
	active    []repository.MarkingClient
	createErr error
	redirect  map[int64]int64
}

func (r *handoverFiles) MarkingClients(context.Context) ([]repository.MarkingClient, error) {
	return slices.Clone(r.active), nil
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

func (r *handoverFiles) CreateMarkingImporterOperation(ctx context.Context, importerID int64, kind string, shipmentID int64, requestKey string, items []repository.MarkingShipmentItem, details repository.JSON, redirect map[int64]int64) (int64, error) {
	if r.createErr != nil {
		return 0, r.createErr
	}
	r.redirect = redirect
	return r.operationFiles.CreateMarkingImporterOperation(ctx, importerID, kind, shipmentID, requestKey, items, details, redirect)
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

// Тот же ключ с другим покупателем — не повтор: от покупателя зависит, кому ушли коды. С тем же — прежняя операция.
func TestCreateImporterOperationHandoverRepeatRecipient(t *testing.T) {
	files, s := handoverService()
	files.active = []repository.MarkingClient{{ID: 7, Name: "Тест Клиент"}}
	act := func(to int64) *HandoverDetails { // to — кому вместо клиента 5; 0 — ему самому
		details := handoverDetails()
		if to != 0 {
			details.Buyers[0] = HandoverBuyer{ClientID: to, OrderClientID: 5, Bin: "123456789012"}
		}
		return details
	}
	key := "k1"
	hand := func(details *HandoverDetails) (repository.MarkingImporterOperation, bool, error) {
		return s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, &key, ownItems(), nil, details)
	}
	first, created, err := hand(act(7))
	if err != nil || !created {
		t.Fatalf("передача: %v, %v", created, err)
	}
	if again, created, err := hand(act(7)); err != nil || created || again.ID != first.ID {
		t.Errorf("повтор с тем же покупателем: %+v, %v, %v", again, created, err)
	}
	for name, details := range map[string]*HandoverDetails{"клиенту заказа": act(0), "другому": act(8)} {
		_, _, err := hand(details)
		wantError(t, "тот же ключ, "+name, err, "conflict: Этот запрос уже использован для другой операции: обновите страницу")
	}
	if len(files.operations) != 1 {
		t.Errorf("операций %d, ждали одну", len(files.operations))
	}
}

// Переадресация доходит до записи картой «клиент заказа → покупатель»; в сохранённом акте orderClientId — только у
// переадресованных, имя — из действующих клиентов, а не присланное; порядок — по клиенту заказа.
func TestCreateImporterOperationHandoverRedirect(t *testing.T) {
	const own3 = `{"clientId":3,"name":"Алия","bin":"333333333333"}`
	for _, tc := range []struct {
		name     string
		buyers   []HandoverBuyer
		redirect map[int64]int64
		want     string // buyers сохранённого акта
	}{
		{"без переадресации", []HandoverBuyer{{ClientID: 5, Bin: "555555555555"}, {ClientID: 3, Bin: "333333333333"}}, nil,
			own3 + `,{"clientId":5,"name":"Клиент","bin":"555555555555"}`},
		{"сам себе — не переадресация", []HandoverBuyer{{ClientID: 5, OrderClientID: 5, Bin: "555555555555"}, {ClientID: 3, Bin: "333333333333"}}, nil,
			own3 + `,{"clientId":5,"name":"Клиент","bin":"555555555555"}`},
		{"одному заказу", []HandoverBuyer{{ClientID: 7, OrderClientID: 5, Name: "подмена", Bin: " 123456789012 "}, {ClientID: 3, Bin: "333333333333"}}, map[int64]int64{5: 7},
			own3 + `,{"clientId":7,"name":"Тест Клиент","bin":"123456789012","orderClientId":5}`},
		{"обоим заказам", []HandoverBuyer{{ClientID: 7, OrderClientID: 5, Bin: "123456789012"}, {ClientID: 7, OrderClientID: 3, Bin: "123456789012"}}, map[int64]int64{3: 7, 5: 7},
			`{"clientId":7,"name":"Тест Клиент","bin":"123456789012","orderClientId":3},{"clientId":7,"name":"Тест Клиент","bin":"123456789012","orderClientId":5}`},
	} {
		files, s := handoverService()
		files.active = []repository.MarkingClient{{ID: 7, Name: "Тест Клиент"}}
		act := handoverDetails()
		act.Buyers = tc.buyers
		_, created, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, act)
		if err != nil || !created || len(files.operations) != 1 {
			t.Errorf("%s: создано %v, %v", tc.name, created, err)
			continue
		}
		if !maps.Equal(files.redirect, tc.redirect) {
			t.Errorf("%s: переадресация %v, ждали %v", tc.name, files.redirect, tc.redirect)
		}
		want := `{"sellerBin":"123456789012","operationType":"Реализация","paperNumber":"А-17","paperDate":"2026-12-25","buyers":[` + tc.want + `]}`
		if got := string(files.operations[0].Details); got != want {
			t.Errorf("%s: записано %s, ждали %s", tc.name, got, want)
		}
	}
}

// Отказ — нехватка кодов, неверный акт или получатель, который принять не может, — ничего не записывает.
func TestCreateImporterOperationHandoverRefused(t *testing.T) {
	files, s := handoverService()
	wrong := handoverDetails()
	wrong.Buyers[0].Bin = "1"
	_, _, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, wrong)
	wantError(t, "неверный акт", err, "details.buyers.0.bin: ИИН/БИН покупателя — 12 цифр")

	files.createErr = &repository.MarkingStockShortError{Short: []repository.MarkingStockShort{{FileID: 1, SourceRow: 5, Stock: 1}}}
	_, created, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, handoverDetails())
	wantError(t, "нехватка", err, "conflict: Введённых в оборот кодов меньше, чем вы передаёте")

	files.active, files.createErr = []repository.MarkingClient{{ID: 7, Name: "Тест Клиент", NoLogin: true}}, repository.ErrMarkingRecipientGone
	redirected := handoverDetails()
	redirected.Buyers[0] = HandoverBuyer{ClientID: 7, OrderClientID: 5, Bin: "123456789012"}
	_, gone, err := s.CreateImporterOperation(t.Context(), 2, repository.MarkingOperationHandover, 0, nil, ownItems(), nil, redirected)
	wantError(t, "получатель без входа", err, "details.buyers: Клиенту нельзя передать: он отключён или у него нет входа")
	created = created || gone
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
