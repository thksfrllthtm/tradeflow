package marking

// Данные окна «Ввести в оборот» импортёра: проверяются и сохраняются вместе с операцией (CreateImporterOperation), в ISMET
// не отправляются.

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// CirculationDetails — данные окна «Ввести в оборот»: декларация на товары, документ соответствия и товары по строкам.
type CirculationDetails struct {
	Declaration CirculationDeclaration `json:"declaration"`
	Document    CirculationDocument    `json:"document"`
	Goods       []CirculationGood      `json:"goods"`
}

// CirculationDeclaration — декларация на товары (ДТ).
type CirculationDeclaration struct {
	Number        string `json:"number"`        // «55403/241226/0012345»
	RegisteredAt  string `json:"registeredAt"`  // ГГГГ-ММ-ДД
	CustomsCode   string `json:"customsCode"`   // код таможенного органа
	DecisionCode  string `json:"decisionCode"`  // из circulationDecisions
	DecidedAt     string `json:"decidedAt"`     // ГГГГ-ММ-ДДTЧЧ:ММ, местное время без пояса
	ExportCountry string `json:"exportCountry"` // ISO-2
	PackageCode   string `json:"packageCode"`   // КИГУ/КИТУ, необязательно
}

// CirculationDocument — документ соответствия.
type CirculationDocument struct {
	Kind     string `json:"kind"` // «Сертификат» или «Декларация»
	Number   string `json:"number"`
	IssuedAt string `json:"issuedAt"` // ГГГГ-ММ-ДД
}

// CirculationGood — товар ДТ: строка заказа или часть её размеров с одним ТН ВЭД.
type CirculationGood struct {
	FileID          int64  `json:"fileId"`
	SourceRow       int    `json:"sourceRow"`
	Sizes           string `json:"sizes"` // «36–37»; может быть пусто
	Tnved           string `json:"tnved"`
	DeclarationItem int    `json:"declarationItem"` // № товара в ДТ
	OriginCountry   string `json:"originCountry"`   // ISO-2
}

const (
	// maxCirculationGoods — товаров за раз: на строку накладной (maxShipmentItems) — до двух кодов ТН ВЭД.
	maxCirculationGoods = 2 * maxShipmentItems
	// maxCirculationText — знаков в номере документа и коде упаковки.
	maxCirculationText = 200
	// maxCirculationSizes — знаков в размерах товара: длиннее — обрезаются (человек их не вводит).
	maxCirculationSizes = 100
	maxDeclarationItem  = 999
	// circulationMinute — раскладка DecidedAt.
	circulationMinute = "2006-01-02T15:04"
)

// circulationDecisions — допустимые коды решения по ДТ: решения о выпуске из классификатора решений таможенных органов
// (приложение 14 к Решению КТС № 378). Условного выпуска (20), отзыва, аннулирования и отказа (40–92) нет.
var circulationDecisions = []string{"10", "11", "12", "13", "14"}

var (
	declarationRe = regexp.MustCompile(`^\d{5,8}/\d{6}/\d{7}$`)
	customsCodeRe = regexp.MustCompile(`^\d{5,8}$`)
	countryRe     = regexp.MustCompile(`^[A-Z]{2}$`)
)

// isTime — value — дата (время) по раскладке layout. Год — 20ГГ: «26» в поле даты браузер отдаёт как 0026.
func isTime(layout, value string) bool {
	t, err := time.Parse(layout, value)
	return err == nil && t.Year()/100 == 20
}

// clean — пробелы любого вида (неразрывный — из PDF, табуляция, перевод строки) — одним обычным, по краям — убраны.
func clean(value string) string { return strings.Join(strings.Fields(value), " ") }

// unprintable — есть управляющие символы: \u0000 не принимает jsonb.
func unprintable(value string) bool { return strings.ContainsFunc(value, unicode.IsControl) }

// validate обрезает пробелы во всех строках данных и проверяет их: форматы, длины, товары — только строк items, у каждой
// из них хотя бы один. Поле ошибки — путь в JSON запроса: details.declaration.number, details.goods.0.tnved.
func (d *CirculationDetails) validate(items []repository.MarkingShipmentItem) error {
	fail := func(field, format string, args ...any) error {
		return &service.ValidationError{Field: "details." + field, Message: fmt.Sprintf(format, args...)}
	}
	dt, doc := &d.Declaration, &d.Document
	for _, s := range []*string{&dt.Number, &dt.RegisteredAt, &dt.CustomsCode, &dt.DecisionCode, &dt.DecidedAt, &dt.ExportCountry,
		&dt.PackageCode, &doc.Kind, &doc.Number, &doc.IssuedAt} {
		*s = clean(*s)
	}
	switch {
	case !declarationRe.MatchString(dt.Number):
		return fail("declaration.number", "Номер ДТ — три части через «/»: 00000/000000/0000000")
	case !isTime(time.DateOnly, dt.RegisteredAt):
		return fail("declaration.registeredAt", "Укажите дату регистрации ДТ")
	case !customsCodeRe.MatchString(dt.CustomsCode):
		return fail("declaration.customsCode", "Код таможенного органа — от 5 до 8 цифр")
	case !slices.Contains(circulationDecisions, dt.DecisionCode):
		return fail("declaration.decisionCode", "Выберите код решения по ДТ")
	case !isTime(circulationMinute, dt.DecidedAt):
		return fail("declaration.decidedAt", "Укажите дату и время решения по ДТ")
	case !countryRe.MatchString(dt.ExportCountry):
		return fail("declaration.exportCountry", "Выберите страну экспорта")
	case utf8.RuneCountInString(dt.PackageCode) > maxCirculationText:
		return fail("declaration.packageCode", "Код упаковки длиннее %d символов", maxCirculationText)
	case unprintable(dt.PackageCode):
		return fail("declaration.packageCode", "В коде упаковки есть непечатаемые символы")
	case doc.Kind != "Сертификат" && doc.Kind != "Декларация":
		return fail("document.kind", "Выберите вид документа: сертификат или декларация")
	case doc.Number == "":
		return fail("document.number", "Укажите номер документа соответствия")
	case utf8.RuneCountInString(doc.Number) > maxCirculationText:
		return fail("document.number", "Номер документа соответствия длиннее %d символов", maxCirculationText)
	case unprintable(doc.Number):
		return fail("document.number", "В номере документа соответствия есть непечатаемые символы")
	case !isTime(time.DateOnly, doc.IssuedAt):
		return fail("document.issuedAt", "Укажите дату выдачи документа соответствия")
	case len(d.Goods) == 0:
		return fail("goods", "Заполните товары")
	case len(d.Goods) > maxCirculationGoods:
		return fail("goods", "Слишком много товаров за раз: больше %d", maxCirculationGoods)
	}

	described := make(map[shipmentItemKey]bool, len(items)) // строка items → есть ли у неё товар
	for _, item := range items {
		described[shipmentItemKey{item.FileID, item.SourceRow}] = false
	}
	for i := range d.Goods {
		g, field := &d.Goods[i], fmt.Sprintf("goods.%d.", i)
		for _, s := range []*string{&g.Sizes, &g.Tnved, &g.OriginCountry} {
			*s = clean(*s)
		}
		if sizes := []rune(g.Sizes); len(sizes) > maxCirculationSizes {
			g.Sizes = string(sizes[:maxCirculationSizes])
		}
		key := shipmentItemKey{g.FileID, g.SourceRow}
		if _, ok := described[key]; !ok {
			return fail(field+"sourceRow", "Товар %d: строки %d нет среди выбранных", i+1, g.SourceRow)
		}
		described[key] = true
		switch {
		case unprintable(g.Sizes):
			return fail(field+"sizes", "Товар %d: в размерах есть непечатаемые символы", i+1)
		case !tnvedRe.MatchString(g.Tnved):
			return fail(field+"tnved", "Товар %d: код ТН ВЭД — 10 цифр", i+1)
		case g.DeclarationItem < 1 || g.DeclarationItem > maxDeclarationItem:
			return fail(field+"declarationItem", "Товар %d: № товара в ДТ — от 1 до %d", i+1, maxDeclarationItem)
		case !countryRe.MatchString(g.OriginCountry):
			return fail(field+"originCountry", "Товар %d: выберите страну происхождения", i+1)
		}
	}
	for _, item := range items {
		if !described[shipmentItemKey{item.FileID, item.SourceRow}] {
			return fail("goods", "Строка %d: заполните данные товара", item.SourceRow)
		}
	}
	return nil
}
