package nct

// Перенос строки инвойса в поля заявки НКТ — так же, как сотрудник заполняет лист Import шаблона:
// name_ru = русская часть наименования + производитель без формы собственности; name_kk и short_name_ru —
// копии; страна — из колонки «производитель» после запятой, нет её там — Китай; tnved — HC code; a4282e5d — производитель
// из кавычек целиком. Текст не исправляется и не транслитерируется.

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// InvoiceRow — нужные колонки строки инвойса (какая колонка какая — выбирает сотрудник).
type InvoiceRow struct {
	No           string `json:"no"`
	Name         string `json:"name"`
	HSCode       string `json:"hsCode"`
	Manufacturer string `json:"manufacturer"`
	GTIN         string `json:"gtin"`
}

// Fields — поля заявки под кодами атрибутов НКТ. Страна и единица — названиями, как в шаблоне;
// коды справочников подставляются при отправке. Quantity — числовой код единицы (Штука — 796).
type Fields struct {
	OKTRU        string `json:"oktru"`
	NameRu       string `json:"name_ru"`
	NameKk       string `json:"name_kk"`
	ShortNameRu  string `json:"short_name_ru"`
	Country      string `json:"country"`
	MeasureUnit  string `json:"measure_unit"`
	Quantity     string `json:"quantity"`
	TNVED        string `json:"tnved"`
	Manufacturer string `json:"a4282e5d"`
	// GTIN — штрих-код товара (нужен обуви); пусто — заявка без него.
	GTIN string `json:"gtin"`
}

// gtinPattern — как у атрибута gtin в НКТ: 8, 12, 13 или 14 цифр.
var gtinPattern = regexp.MustCompile(`^(\d{8}|\d{12}|\d{13}|\d{14})$`)

const gtinMessage = "GTIN — это 8, 12, 13 или 14 цифр без пробелов и букв"

// Settings — настройки модуля (app_settings, ключ nct.settings).
type Settings struct {
	// MeasureUnit — единица новых строк; Units — единицы компании для выбора в строке партии (MeasureUnit — среди них).
	MeasureUnit string   `json:"measureUnit"`
	Units       []string `json:"units"`
	// AutoDuplicateThreshold — при похожей карточке с совпадением не ниже порога (%) выбрать её
	// автоматически; 0 — выключено, решает сотрудник.
	AutoDuplicateThreshold float64 `json:"autoDuplicateThreshold"`
}

func DefaultSettings() Settings {
	return Settings{MeasureUnit: "Штука", Units: []string{"Штука"}}
}

// DefaultCountry — страна новой строки, если в ячейке производителя инвойса её нет: почти все инвойсы из Китая.
// Написание — как в справочнике НКТ (CN — «КИТАЙ», на странице — «Китай»); сотрудник меняет её в строке или
// «Изменить для всех».
const DefaultCountry = "КИТАЙ"

// BuildFields — поля заявки из строки инвойса; unitCode — код единицы settings.MeasureUnit из справочника.
// Производитель в наименовании — целиком, с формой собственности («… CO., LTD.»): автомодерация НКТ ищет в
// наименовании ровно то, что записано в поле «Наименование производителя».
func BuildFields(row InvoiceRow, settings Settings, unitCode string) Fields {
	manufacturer, country := splitManufacturer(row.Manufacturer)
	if country == "" {
		country = DefaultCountry
	}
	manufacturer = Latinize(manufacturer)
	name := strings.TrimSpace(Latinize(RussianName(row.Name)) + " " + manufacturer)
	return Fields{
		NameRu: name, NameKk: name, ShortNameRu: name,
		Country: country, MeasureUnit: settings.MeasureUnit, Quantity: unitCode,
		TNVED: strings.Join(strings.Fields(row.HSCode), ""), Manufacturer: manufacturer,
		GTIN: strings.Join(strings.Fields(row.GTIN), ""),
	}
}

// RussianName — наименование до «/», после которой идёт китайский текст без кириллицы: «Сверло / 钻头» →
// «Сверло». «/» внутри русской части (размеры «1/2») — часть наименования.
func RussianName(name string) string {
	for i, r := range name {
		if r == '/' && hasHan(name[i+1:]) && !hasCyrillic(name[i+1:]) {
			return strings.TrimSpace(name[:i])
		}
	}
	return strings.TrimSpace(name)
}

func hasHan(text string) bool {
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func hasCyrillic(text string) bool {
	for _, r := range text {
		if unicode.Is(unicode.Cyrillic, r) {
			return true
		}
	}
	return false
}

// splitManufacturer: ` "SHENZHEN JASIC СО., LTD.", Китай` → название из кавычек и страна после запятой.
// Без кавычек — всё до последней запятой и страна после неё, если после запятой не форма собственности
// («Huairen Porcelain Co., Ltd.» — страны нет, название целиком).
func splitManufacturer(value string) (name, country string) {
	value = strings.TrimSpace(value)
	open := strings.IndexAny(value, `"«“`)
	if open >= 0 {
		_, size := utf8.DecodeRuneInString(value[open:])
		rest := value[open+size:]
		if end := strings.LastIndexAny(rest, `"»”`); end >= 0 {
			name = strings.TrimSpace(rest[:end])
			tail := rest[end:]
			if comma := strings.LastIndex(tail, ","); comma >= 0 {
				country = strings.TrimSpace(tail[comma+1:])
			}
			return name, country
		}
	}
	if comma := strings.LastIndex(value, ","); comma >= 0 {
		tail := strings.TrimSpace(value[comma+1:])
		if !legalForms[strings.ToLower(strings.Trim(Latinize(tail), ". "))] {
			return strings.TrimSpace(value[:comma]), tail
		}
	}
	return value, ""
}

// legalForms — формы собственности, которые стоят после запятой в названии и страной не являются.
var legalForms = map[string]bool{
	"ltd": true, "co": true, "co., ltd": true, "llc": true, "inc": true, "limited": true, "corp": true,
	"gmbh": true, "ag": true, "s.a": true, "s.r.l": true, "plc": true, "тоо": true, "ооо": true, "ао": true, "зао": true,
}

// lookalikes — кириллические буквы, неотличимые от латинских (строчные — только те, что совпадают начертанием).
var lookalikes = map[rune]rune{
	'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X', 'І': 'I',
	'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i',
}

// Latinize заменяет кириллические двойники латиницей там, где они попали в латинский текст (Excel поставщиков:
// «TECНNOLOGY СО.» с русскими Н, С, О — НКТ тогда не находит бренд в наименовании). Меняется слово, где латиница
// и кириллица перемешаны, или любое слово, если весь текст в основном латинский, — и только если все кириллические
// буквы слова — двойники. Русские слова («Сверло», «ООО Ромашка») остаются как есть.
func Latinize(text string) string {
	latin, cyrillic := 0, 0
	for _, r := range text {
		if unicode.Is(unicode.Latin, r) {
			latin++
		} else if unicode.Is(unicode.Cyrillic, r) {
			cyrillic++
		}
	}
	runes := []rune(text)
	var out strings.Builder
	for i := 0; i < len(runes); {
		if !unicode.IsLetter(runes[i]) {
			out.WriteRune(runes[i])
			i++
			continue
		}
		j := i
		for j < len(runes) && unicode.IsLetter(runes[j]) {
			j++
		}
		out.WriteString(latinizeWord(runes[i:j], latin > cyrillic))
		i = j
	}
	return out.String()
}

func latinizeWord(word []rune, mostlyLatin bool) string {
	hasLatin, hasCyrillic := false, false
	for _, r := range word {
		if unicode.Is(unicode.Latin, r) {
			hasLatin = true
		} else if unicode.Is(unicode.Cyrillic, r) {
			if _, ok := lookalikes[r]; !ok {
				return string(word)
			}
			hasCyrillic = true
		}
	}
	if !hasCyrillic || !(hasLatin || mostlyLatin) {
		return string(word)
	}
	out := make([]rune, len(word))
	for i, r := range word {
		if latin, ok := lookalikes[r]; ok {
			out[i] = latin
		} else {
			out[i] = r
		}
	}
	return string(out)
}

// RequestBody — тело заявки на базовую карточку; countryCode и unitCode — коды из справочников НКТ.
// Пустые поля не передаются.
func RequestBody(f Fields, countryCode, unitCode string) ProductRequest {
	attributes := []Attribute{}
	add := func(code, value string) {
		if value = strings.TrimSpace(value); value != "" {
			attributes = append(attributes, Attribute{Code: code, Value: value})
		}
	}
	add("gtin", f.GTIN)
	add("name_ru", f.NameRu)
	add("name_kk", f.NameKk)
	add("short_name_ru", f.ShortNameRu)
	add("country", countryCode)
	add("tnved", f.TNVED)
	if unitCode != "" || f.Quantity != "" {
		measure := Attribute{Code: "measure"}
		for _, item := range []Attribute{{Code: "measure_unit", Value: unitCode}, {Code: "quantity", Value: strings.TrimSpace(f.Quantity)}} {
			if item.Value != "" {
				measure.Attributes = append(measure.Attributes, item)
			}
		}
		attributes = append(attributes, measure)
	}
	add("a4282e5d", f.Manufacturer)
	return ProductRequest{OKTRU: strings.TrimSpace(f.OKTRU), AutoPublication: true, Attributes: attributes}
}
