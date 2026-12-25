package marking

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// circulationItems — позиции операции: строки 5 и 6 заказа 1.
func circulationItems() []repository.MarkingShipmentItem {
	return []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 300}, {FileID: 1, SourceRow: 6, Count: 10}}
}

// circulationDetails — правильные данные под circulationItems: у строки 5 два товара (размеры с разными ТН ВЭД), у 6 — один.
func circulationDetails() *CirculationDetails {
	return &CirculationDetails{
		Declaration: CirculationDeclaration{Number: "55403/241226/0012345", RegisteredAt: "2026-12-24", CustomsCode: "55403", DecisionCode: "10",
			DecidedAt: "2026-12-24T16:20", ExportCountry: "CN", PackageCode: "046"},
		Document: CirculationDocument{Kind: "Сертификат", Number: "ЕАЭС KG 417/043.CN.02.12345", IssuedAt: "2025-07-10"},
		Goods: []CirculationGood{
			{FileID: 1, SourceRow: 5, Sizes: "36–37", Tnved: "6403911100", DeclarationItem: 1, OriginCountry: "CN"},
			{FileID: 1, SourceRow: 5, Sizes: "38–41", Tnved: "6403911800", DeclarationItem: 2, OriginCountry: "CN"},
			{FileID: 1, SourceRow: 6, Sizes: "", Tnved: "6404199000", DeclarationItem: 3, OriginCountry: "VN"},
		},
	}
}

func TestCirculationDetailsValidate(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*CirculationDetails)
		field  string // "" — ошибки нет
	}{
		{"правильные, у строки 5 два товара", func(*CirculationDetails) {}, ""},
		{"границы длин", func(d *CirculationDetails) {
			d.Declaration.Number, d.Declaration.CustomsCode, d.Declaration.PackageCode = "12345678/241226/0012345", "12345678", strings.Repeat("я", 200)
			d.Document.Kind, d.Document.Number = "Декларация", strings.Repeat("я", 200)
			d.Goods[0].Sizes, d.Goods[0].DeclarationItem = strings.Repeat("я", 100), 999
		}, ""},
		{"без кода упаковки", func(d *CirculationDetails) { d.Declaration.PackageCode = "" }, ""},
		{"товаров — предел", func(d *CirculationDetails) {
			d.Goods = append(slices.Repeat(d.Goods[:1], maxCirculationGoods-1), d.Goods[2])
		}, ""},

		{"номер ДТ пуст", func(d *CirculationDetails) { d.Declaration.Number = "" }, "details.declaration.number"},
		{"номер ДТ, 4 цифры таможни", func(d *CirculationDetails) { d.Declaration.Number = "5540/241226/0012345" }, "details.declaration.number"},
		{"номер ДТ, 9 цифр таможни", func(d *CirculationDetails) { d.Declaration.Number = "554031234/241226/0012345" }, "details.declaration.number"},
		{"номер ДТ, 6 цифр в конце", func(d *CirculationDetails) { d.Declaration.Number = "55403/241226/001234" }, "details.declaration.number"},
		{"номер ДТ, лишняя строка", func(d *CirculationDetails) { d.Declaration.Number = "55403/241226/0012345\n1" }, "details.declaration.number"},
		{"дата регистрации не ISO", func(d *CirculationDetails) { d.Declaration.RegisteredAt = "24.12.2026" }, "details.declaration.registeredAt"},
		{"дата регистрации, нет такого дня", func(d *CirculationDetails) { d.Declaration.RegisteredAt = "2026-02-30" }, "details.declaration.registeredAt"},
		{"код таможни, 4 цифры", func(d *CirculationDetails) { d.Declaration.CustomsCode = "5540" }, "details.declaration.customsCode"},
		{"код таможни, 9 цифр", func(d *CirculationDetails) { d.Declaration.CustomsCode = "554031234" }, "details.declaration.customsCode"},
		{"код решения — условный выпуск", func(d *CirculationDetails) { d.Declaration.DecisionCode = "20" }, "details.declaration.decisionCode"},
		{"дата регистрации, год 0026", func(d *CirculationDetails) { d.Declaration.RegisteredAt = "0026-12-24" }, "details.declaration.registeredAt"},
		{"решение, год 0026", func(d *CirculationDetails) { d.Declaration.DecidedAt = "0026-12-24T16:20" }, "details.declaration.decidedAt"},
		{"дата документа, год 0025", func(d *CirculationDetails) { d.Document.IssuedAt = "0025-07-10" }, "details.document.issuedAt"},
		{"решение без времени", func(d *CirculationDetails) { d.Declaration.DecidedAt = "2026-12-24" }, "details.declaration.decidedAt"},
		{"решение с секундами", func(d *CirculationDetails) { d.Declaration.DecidedAt = "2026-12-24T16:20:00" }, "details.declaration.decidedAt"},
		{"страна экспорта строчными", func(d *CirculationDetails) { d.Declaration.ExportCountry = "cn" }, "details.declaration.exportCountry"},
		{"страна экспорта, 3 буквы", func(d *CirculationDetails) { d.Declaration.ExportCountry = "CHN" }, "details.declaration.exportCountry"},
		{"код упаковки, 201 знак", func(d *CirculationDetails) { d.Declaration.PackageCode = strings.Repeat("я", 201) }, "details.declaration.packageCode"},
		{"код упаковки, непечатаемый", func(d *CirculationDetails) { d.Declaration.PackageCode = "04\x1d6" }, "details.declaration.packageCode"},
		{"вид документа", func(d *CirculationDetails) { d.Document.Kind = "Справка" }, "details.document.kind"},
		{"номер документа пуст", func(d *CirculationDetails) { d.Document.Number = "  " }, "details.document.number"},
		{"номер документа, 201 знак", func(d *CirculationDetails) { d.Document.Number = strings.Repeat("я", 201) }, "details.document.number"},
		{"номер документа, непечатаемый", func(d *CirculationDetails) { d.Document.Number = "ЕАЭС\x00KG" }, "details.document.number"},
		{"дата документа", func(d *CirculationDetails) { d.Document.IssuedAt = "" }, "details.document.issuedAt"},

		{"товаров нет", func(d *CirculationDetails) { d.Goods = nil }, "details.goods"},
		{"товаров больше предела", func(d *CirculationDetails) {
			d.Goods = append(slices.Repeat(d.Goods[:1], maxCirculationGoods), d.Goods[2])
		}, "details.goods"},
		{"у строки 6 нет товара", func(d *CirculationDetails) { d.Goods = d.Goods[:2] }, "details.goods"},
		{"товар не выбранной строки", func(d *CirculationDetails) { d.Goods[1].SourceRow = 7 }, "details.goods.1.sourceRow"},
		{"товар другого заказа", func(d *CirculationDetails) { d.Goods[2].FileID = 2 }, "details.goods.2.sourceRow"},
		{"размеры, непечатаемый", func(d *CirculationDetails) { d.Goods[0].Sizes = "36\x0037" }, "details.goods.0.sizes"},
		{"ТН ВЭД, 9 цифр", func(d *CirculationDetails) { d.Goods[0].Tnved = "640391110" }, "details.goods.0.tnved"},
		{"ТН ВЭД не цифры", func(d *CirculationDetails) { d.Goods[2].Tnved = "640419900?" }, "details.goods.2.tnved"},
		{"№ товара 0", func(d *CirculationDetails) { d.Goods[0].DeclarationItem = 0 }, "details.goods.0.declarationItem"},
		{"№ товара 1000", func(d *CirculationDetails) { d.Goods[1].DeclarationItem = 1000 }, "details.goods.1.declarationItem"},
		{"страна происхождения", func(d *CirculationDetails) { d.Goods[2].OriginCountry = "" }, "details.goods.2.originCountry"},
	} {
		details := circulationDetails()
		tc.change(details)
		err := details.validate(circulationItems())
		var validation *service.ValidationError
		switch {
		case tc.field == "" && err != nil:
			t.Errorf("%s: ошибка %v", tc.name, err)
		case tc.field != "" && (!errors.As(err, &validation) || validation.Field != tc.field || validation.Message == ""):
			t.Errorf("%s: %#v, ждали поле %s", tc.name, err, tc.field)
		}
	}
}

// Код решения по ДТ — только решения о выпуске, 10–14.
func TestCirculationDetailsValidateDecisions(t *testing.T) {
	for code, ok := range map[string]bool{"10": true, "11": true, "12": true, "13": true, "14": true,
		"": false, "1": false, "15": false, "20": false, "40": false, "90": false, "92": false} {
		details := circulationDetails()
		details.Declaration.DecisionCode = code
		if err := details.validate(circulationItems()); (err == nil) != ok {
			t.Errorf("код %q: %v", code, err)
		}
	}
}

// Пробелы любого вида внутри строки — одним обычным (неразрывный из PDF — не отказ); размеры длиннее предела обрезаются.
func TestCirculationDetailsValidateCleans(t *testing.T) {
	details := circulationDetails()
	details.Document.Number, details.Goods[0].Sizes = "ЕАЭС\u00a0№\tBY/112", strings.Repeat("я", maxCirculationSizes+1)
	err := details.validate(circulationItems())
	if err != nil || details.Document.Number != "ЕАЭС № BY/112" || details.Goods[0].Sizes != strings.Repeat("я", maxCirculationSizes) {
		t.Fatalf("%v: номер %q, размеров %d", err, details.Document.Number, len([]rune(details.Goods[0].Sizes)))
	}
}

// Пробелы по краям обрезаются во всех строках данных.
func TestCirculationDetailsValidateTrims(t *testing.T) {
	details := circulationDetails()
	dt, doc := &details.Declaration, &details.Document
	fields := []*string{&dt.Number, &dt.RegisteredAt, &dt.CustomsCode, &dt.DecisionCode, &dt.DecidedAt, &dt.ExportCountry, &dt.PackageCode, &doc.Kind, &doc.Number, &doc.IssuedAt}
	for i := range details.Goods {
		g := &details.Goods[i]
		fields = append(fields, &g.Sizes, &g.Tnved, &g.OriginCountry)
	}
	for _, field := range fields {
		*field = " " + *field + "\t\n"
	}
	if err := details.validate(circulationItems()); err != nil || !reflect.DeepEqual(details, circulationDetails()) {
		t.Errorf("%v: %+v", err, details)
	}
}

// operationFiles — операции импортёра в памяти (остальные методы FileRepository тесту не нужны); склад пуст, поэтому в
// снимке нет названий. operations — всё, что ушло на запись.
type operationFiles struct {
	FileRepository
	operations []repository.MarkingImporterOperation
}

func (r *operationFiles) MarkingOrderClients(context.Context, []int64) ([]repository.MarkingOrderClient, error) {
	return []repository.MarkingOrderClient{{ID: 5, Name: "Клиент"}}, nil
}

func (r *operationFiles) MarkingImporterStock(context.Context, int64) ([]repository.MarkingImporterStockRow, error) {
	return nil, nil
}

func (r *operationFiles) MarkingStockCells(context.Context, []int64, string) ([]repository.MarkingStockCells, error) {
	return nil, nil
}

func (r *operationFiles) CreateMarkingImporterOperation(_ context.Context, importerID int64, kind string, _ int64, requestKey string, items []repository.MarkingShipmentItem, details repository.JSON, _ map[int64]int64) (int64, error) {
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	id := int64(len(r.operations) + 1)
	r.operations = append(r.operations, repository.MarkingImporterOperation{ID: id, ImporterID: importerID, Kind: kind, Items: encoded, Details: details, RequestKey: &requestKey})
	return id, nil
}

func (r *operationFiles) MarkingImporterOperation(_ context.Context, id int64) (repository.MarkingImporterOperation, error) {
	return r.operations[id-1], nil
}

func (r *operationFiles) MarkingImporterOperationByKey(_ context.Context, importerID int64, kind, key string) (repository.MarkingImporterOperation, error) {
	for _, operation := range r.operations {
		if operation.ImporterID == importerID && operation.Kind == kind && *operation.RequestKey == key {
			return operation, nil
		}
	}
	return repository.MarkingImporterOperation{}, repository.ErrNotFound
}

// Данные декларации операции: у ввода в оборот обязательны и проверяются до записи, сохраняются обрезанными;
// передаче клиенту они не заменяют данных акта — отказ; повтор по ключу возвращает созданную операцию, details не проверяя.
func TestCreateImporterOperationDetails(t *testing.T) {
	const importer = 2
	files := &operationFiles{}
	s := NewService(nil, files, nil, nil)
	create := func(kind string, key *string, details *CirculationDetails) (repository.MarkingImporterOperation, bool, error) {
		return s.CreateImporterOperation(t.Context(), importer, kind, 0, key, circulationItems(), details, nil)
	}
	wrong := circulationDetails()
	wrong.Goods[1].Tnved = "6403"

	_, _, err := create(repository.MarkingOperationCirculate, nil, nil)
	wantError(t, "без данных", err, "details: Заполните данные декларации")
	_, _, err = create(repository.MarkingOperationCirculate, nil, wrong)
	wantError(t, "неверный ТН ВЭД", err, "details.goods.1.tnved: Товар 2: код ТН ВЭД — 10 цифр")
	if len(files.operations) != 0 {
		t.Fatalf("отказ записан: %+v", files.operations)
	}

	key, spaced := "k1", circulationDetails()
	spaced.Declaration.Number = " 55403/241226/0012345 "
	operation, created, err := create(repository.MarkingOperationCirculate, &key, spaced)
	if err != nil || !created || len(files.operations) != 1 {
		t.Fatalf("ввод в оборот: %+v, %v, %v", operation, created, err)
	}
	const want = `{"declaration":{"number":"55403/241226/0012345","registeredAt":"2026-12-24","customsCode":"55403","decisionCode":"10",` +
		`"decidedAt":"2026-12-24T16:20","exportCountry":"CN","packageCode":"046"},` +
		`"document":{"kind":"Сертификат","number":"ЕАЭС KG 417/043.CN.02.12345","issuedAt":"2025-07-10"},"goods":[` +
		`{"fileId":1,"sourceRow":5,"sizes":"36–37","tnved":"6403911100","declarationItem":1,"originCountry":"CN"},` +
		`{"fileId":1,"sourceRow":5,"sizes":"38–41","tnved":"6403911800","declarationItem":2,"originCountry":"CN"},` +
		`{"fileId":1,"sourceRow":6,"sizes":"","tnved":"6404199000","declarationItem":3,"originCountry":"VN"}]}`
	if got := string(files.operations[0].Details); got != want {
		t.Errorf("записано %s, ждали %s", got, want)
	}

	for name, details := range map[string]*CirculationDetails{"без данных": nil, "с неверными": wrong} {
		again, created, err := create(repository.MarkingOperationCirculate, &key, details)
		if err != nil || created || again.ID != operation.ID || len(files.operations) != 1 {
			t.Errorf("повтор по ключу %s: %+v, %v, %v", name, again, created, err)
		}
	}

	for name, details := range map[string]*CirculationDetails{"без данных": nil, "с данными": circulationDetails(), "с неверными": wrong} {
		_, created, err := create(repository.MarkingOperationHandover, nil, details)
		wantError(t, "передача клиенту без акта, "+name, err, "details: Заполните данные акта")
		if created || len(files.operations) != 1 {
			t.Errorf("передача клиенту без акта %s: записано %+v", name, files.operations)
		}
	}
}
