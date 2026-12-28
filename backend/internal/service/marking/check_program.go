package marking

// Проверка программой: обязательные поля, значения не из списков сайта, явные противоречия между полями и количества
// (в том числе записанные не числом).
// Без ИИ, работает всегда; тексты — для клиента. Только поля сайта (fieldOrder); ячейки-вопросы пропускаются.

import (
	"fmt"
	"slices"
	"strings"

	"github.com/shopspring/decimal"
)

// requiredFields — поля сайта, без которых заказ не примут.
var requiredFields = []string{"brand", "article", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "sizes", "totalPairs"}

var (
	// summerKinds — открытая обувь: зимней не бывает.
	summerKinds = []string{"Босоножки", "Сандалии", "Сандалеты", "Римские сандалии", "Вьетнамки", "Сланцы", "Сланцы (шлепанцы)",
		"Пантолеты (шлепанцы)", "Гладиаторы"}
	// winterKinds — зимняя обувь: летней и пляжной не бывает.
	winterKinds = []string{"Валенки", "Унты", "Угги", "Дутики", "Луноходы", "Бурки", "Сноубутсы"}
)

// programRemarks — замечания программы по строкам, ещё не слитые (mergeRemarks): по одному полю строки — не больше
// одного, приоритет: пусто → не из списка → противоречие → количества. В конце — повторы артикула между строками.
func programRemarks(rows []Row) []Remark {
	var out []Remark
	for _, row := range rows {
		remarked := map[string]bool{}
		add := func(field, text, suggestion string) {
			cell := row.Cells[field]
			if remarked[field] || cell.Status == StatusAsk {
				return
			}
			remarked[field] = true
			out = append(out, Remark{Rows: []int{row.SourceRow}, Field: field, Text: text, Suggestion: suggestion, current: cell.Value})
		}
		// value — значение ячейки; у вопроса — "": вопрос и так держит проверку.
		value := func(field string) string {
			if cell := row.Cells[field]; cell.Status != StatusAsk {
				return cell.Value
			}
			return ""
		}
		filled := func(field string) bool { return strings.TrimSpace(value(field)) != "" }

		for _, field := range requiredFields {
			if !filled(field) {
				text := "Поле не заполнено — впишите значение"
				if Options(field) != nil {
					text = "Поле не заполнено — выберите значение из списка"
				}
				add(field, text, "")
			}
		}

		for _, field := range fieldOrder {
			options, current := Options(field.Key), value(field.Key)
			if options == nil || !filled(field.Key) || slices.Contains(options, current) {
				continue
			}
			shown := strings.TrimSpace(current)
			text := "Значения «" + shown + "» нет в списке сайта — выберите значение из списка"
			if field.Key == "brand" {
				text = "Марки «" + shown + "» нет в списке сайта — выберите марку из списка или сначала заведите её на сайте"
			}
			suggestion := toOption(field.Key, current)
			if suggestion == current {
				suggestion = ""
			}
			add(field.Key, text, suggestion)
		}

		tokens := sizeTokens(value("sizes"), value("pairsPerBox"), value("totalPairs"))
		var lo, hi decimal.Decimal
		sized, summed, S := false, true, 0
		for _, t := range tokens {
			if !t.ok {
				summed = false
				continue
			}
			if !sized || t.lo.LessThan(lo) {
				lo = t.lo
			}
			if !sized || t.hi.GreaterThan(hi) {
				hi = t.hi
			}
			sized = true
			S += t.qty
		}

		gender, child, usage, kind := value("gender"), value("child"), value("usage"), value("kind")
		switch {
		case child == "Нет" && (gender == "Детский" || gender == "Детский мальчик"):
			add("child", "Назначение — «"+gender+"», а в поле «Продукция для детей/подростков» стоит «Нет»", "Да")
		case child == "Нет" && usage == "Детская обувь":
			add("child", "Назначение обуви — «Детская обувь», а в поле «Продукция для детей/подростков» стоит «Нет»", "Да")
		case child == "Нет" && sized && hi.LessThanOrEqual(decimal.NewFromInt(33)):
			add("child", sizesSay(lo, hi, "детские", "детский")+", а в поле «Продукция для детей/подростков» стоит «Нет»", "Да")
		case child == "Да" && sized && lo.GreaterThanOrEqual(decimal.NewFromInt(42)):
			add("child", sizesSay(lo, hi, "взрослые", "взрослый")+", а в поле «Продукция для детей/подростков» стоит «Да»", "Нет")
		}
		if gender == "Мужской" && child == "Нет" && sized && hi.LessThanOrEqual(decimal.NewFromInt(36)) {
			add("gender", sizesSay(lo, hi, "не мужские", "не мужской")+": проверьте назначение", "")
		}
		if slices.Contains(summerKinds, kind) && usage == "Зимняя обувь" ||
			slices.Contains(winterKinds, kind) && (usage == "Летняя обувь" || usage == "Пляжная обувь") {
			add("usage", "Вид обуви — «"+kind+"», а назначение — «"+usage+"»: так не бывает, выберите другое назначение", "")
		}

		// Количества — те же условия, что при разборе (countCells).
		B, _ := parseCount(value("boxes"))
		P, _ := parseCount(value("pairsPerBox"))
		T, _ := parseCount(value("totalPairs"))
		// Количество не числом («6 пар», «шесть») молча не проходит; итого — ещё и от 1: по нему выдаются коды (codesBlock).
		for _, field := range []string{"boxes", "pairsPerBox", "totalPairs"} {
			need := "Нужно целое число"
			n, ok := parseCount(value(field))
			if field == "totalPairs" {
				need, ok = need+" от 1", ok && n >= 1
			}
			if filled(field) && !ok {
				add(field, need+", а записано «"+strings.TrimSpace(value(field))+"»", "")
			}
		}
		if B > 0 && P > 0 && T > 0 && B*P != T {
			add("totalPairs", fmt.Sprintf("Коробок %d × пар в коробке %d = %d, а итого %d", B, P, B*P, T), "")
		}
		if slices.ContainsFunc(tokens, func(t sizeToken) bool { return !sizeTokenRe.MatchString(t.text) }) {
			add("sizes", "Размерный ряд записан не так, как принимает сайт — нужно в виде «36-2, 37-4»", "")
		}
		// Вид верный, но ряд не читается: количество 0, размер вне 10–50 или «36-41» без совпадения с итого.
		if !summed {
			add("sizes", "Не удалось прочитать размерный ряд: проверьте размеры и количество пар — нужно в виде «36-2, 37-4»", "")
		}
		// Один размер несколько раз («36-2, 36-4») — раньше расхождения с итого: без повтора сумма может и сойтись.
		var repeated []string
		for i, t := range tokens {
			first := slices.IndexFunc(tokens[:i], func(o sizeToken) bool { return t.ok && o.ok && o.lo.Equal(t.lo) && o.hi.Equal(t.hi) })
			if first < 0 {
				continue
			}
			if label := strings.ReplaceAll(tokens[first].label, "/", "-"); !slices.Contains(repeated, label) {
				repeated = append(repeated, label)
			}
		}
		switch len(repeated) {
		case 0:
		case 1:
			add("sizes", "Размер "+repeated[0]+" записан несколько раз — оставьте одну запись с общим количеством пар", "")
		default:
			add("sizes", "Размеры "+strings.Join(repeated, ", ")+" записаны несколько раз — оставьте по одной записи с общим количеством пар", "")
		}
		if summed && S > 0 && T > 0 && S != T && !(B > 0 && S*B == T) {
			add("sizes", fmt.Sprintf("По размерам %d пар, а итого %d", S, T), "")
		}
	}

	// Один артикул в нескольких строках (без регистра и лишних пробелов) — одно замечание на все эти строки: их номера
	// клиенту показывает сайт. Пустой артикул и артикул-вопрос в счёт не идут: по ним замечание или вопрос уже есть.
	// ponytail: владелец отправленного заказа проверяет только строки на правке (CheckFile) — повтор с остальными
	// строками заказа не виден; передавать сюда всю таблицу, если такие повторы появятся.
	var articles []*Remark
	byArticle := map[string]*Remark{}
	for _, row := range rows {
		cell := row.Cells["article"]
		key := NormKey(cell.Value)
		if cell.Status == StatusAsk || key == "" {
			continue
		}
		if byArticle[key] == nil {
			byArticle[key] = &Remark{Field: "article", Text: "Артикул повторяется в нескольких строках — проверьте, нет ли ошибки или повтора строки", current: cell.Value}
			articles = append(articles, byArticle[key])
		}
		byArticle[key].Rows = append(byArticle[key].Rows, row.SourceRow)
	}
	for _, remark := range articles {
		if len(remark.Rows) > 1 {
			out = append(out, *remark)
		}
	}
	return out
}

// sizesSay — «Размеры 28–33 — детские» или «Размер 33 — детский».
func sizesSay(lo, hi decimal.Decimal, many, one string) string {
	if lo.Equal(hi) {
		return "Размер " + lo.String() + " — " + one
	}
	return "Размеры " + lo.String() + "–" + hi.String() + " — " + many
}

// withProgram — замечания ИИ без строк, где по тому же полю есть замечание программы (замечание без строк
// отбрасывается), вместе с замечаниями программы — одним списком (mergeRemarks).
func withProgram(ai, program []Remark) []Remark {
	type place struct {
		row   int
		field string
	}
	taken := map[place]bool{}
	for _, remark := range program {
		for _, row := range remark.Rows {
			taken[place{row, remark.Field}] = true
		}
	}
	all := make([]Remark, 0, len(ai)+len(program))
	for _, remark := range ai {
		remark.Rows = slices.DeleteFunc(slices.Clone(remark.Rows), func(row int) bool { return taken[place{row, remark.Field}] })
		all = append(all, remark)
	}
	return mergeRemarks(append(all, program...))
}
