package marking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// Проверка программой: тексты, поля и предложения — как их увидит клиент; по полю строки — одно замечание.
func TestProgramRemarks(t *testing.T) {
	const (
		emptyList = "Поле не заполнено — выберите значение из списка"
		emptyText = "Поле не заполнено — впишите значение"
		childNo   = ", а в поле «Продукция для детей/подростков» стоит «Нет»"
		childYes  = ", а в поле «Продукция для детей/подростков» стоит «Да»"
		format    = "Размерный ряд записан не так, как принимает сайт — нужно в виде «36-2, 37-4»"
		unread    = "Не удалось прочитать размерный ряд: проверьте размеры и количество пар — нужно в виде «36-2, 37-4»"
		whole     = "Нужно целое число, а записано "
		from1     = "Нужно целое число от 1, а записано "
		repeatOne = " записан несколько раз — оставьте одну запись с общим количеством пар"
	)
	// counts — размерный ряд и количества (коробок, пар в коробке, итого).
	counts := func(sizes, boxes, perBox, total string) map[string]Cell {
		return map[string]Cell{"sizes": okCell("", sizes), "boxes": okCell(boxes, boxes), "pairsPerBox": okCell(perBox, perBox),
			"totalPairs": okCell(total, total)}
	}
	// with — ячейки a, поверх них b.
	with := func(a, b map[string]Cell) map[string]Cell {
		out := map[string]Cell{}
		for key, cell := range a {
			out[key] = cell
		}
		for key, cell := range b {
			out[key] = cell
		}
		return out
	}
	usageKind := func(kind, usage string) map[string]Cell {
		return map[string]Cell{"kind": okCell(kind, kind), "usage": okCell(usage, usage)}
	}
	for _, tc := range []struct {
		name string
		set  map[string]Cell
		drop []string
		want string
	}{
		{"чистая строка", nil, nil, ""},
		{"необязательные поля пусты", map[string]Cell{"name": okCell("", ""), "heel": okCell("", ""), "boxes": okCell("", ""),
			"pairsPerBox": okCell("", "")}, nil, ""},

		// Пустые обязательные поля: «не из списка» за пустое поле не пишется.
		{"марка пуста", map[string]Cell{"brand": okCell("", "")}, nil, "[2]|brand|" + emptyList + "||false"},
		{"цвет — одни пробелы", map[string]Cell{"color": okCell("", "   ")}, nil, "[2]|color|" + emptyList + "||false"},
		{"ячейки подкладки нет", nil, []string{"lining"}, "[2]|lining|" + emptyList + "||false"},
		{"артикул пуст", map[string]Cell{"article": okCell("", "")}, nil, "[2]|article|" + emptyText + "||false"},
		{"размерный ряд пуст", map[string]Cell{"sizes": okCell("", "")}, nil, "[2]|sizes|" + emptyText + "||false"},
		{"итого пусто", map[string]Cell{"totalPairs": okCell("", "")}, nil, "[2]|totalPairs|" + emptyText + "||false"},
		{"все обязательные пусты", map[string]Cell{"name": okCell("", "Кроссовки")},
			[]string{"brand", "article", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "heel", "sizes", "boxes",
				"pairsPerBox", "totalPairs"},
			"[2]|brand|" + emptyList + "||false\n[2]|article|" + emptyText + "||false\n[2]|color|" + emptyList + "||false\n" +
				"[2]|kind|" + emptyList + "||false\n[2]|child|" + emptyList + "||false\n[2]|gender|" + emptyList + "||false\n" +
				"[2]|usage|" + emptyList + "||false\n[2]|upper|" + emptyList + "||false\n[2]|lining|" + emptyList + "||false\n" +
				"[2]|sole|" + emptyList + "||false\n[2]|sizes|" + emptyText + "||false\n[2]|totalPairs|" + emptyText + "||false"},

		// Ячейки-вопросы не проверяются: ни пустота, ни список, ни противоречия по ним.
		{"вопрос в пустой марке", map[string]Cell{"brand": {Status: StatusAsk}}, nil, ""},
		{"вопрос со значением не из списка", map[string]Cell{"kind": {Value: "Нечто", Status: StatusAsk}}, nil, ""},
		{"вопрос в «для детей» при детском назначении", map[string]Cell{"child": {Value: "Нет", Status: StatusAsk},
			"gender": okCell("", "Детский")}, nil, ""},
		{"вопрос в размерном ряду", map[string]Cell{"sizes": {Value: "36/2", Status: StatusAsk}, "child": okCell("", "Да")}, nil, ""},

		// Значение не из списка сайта.
		{"марки нет в списке", map[string]Cell{"brand": okCell("", "Foo Bar")}, nil,
			"[2]|brand|Марки «Foo Bar» нет в списке сайта — выберите марку из списка или сначала заведите её на сайте||false"},
		{"марка в другом регистре", map[string]Cell{"brand": okCell("", "bonavi")}, nil,
			"[2]|brand|Марки «bonavi» нет в списке сайта — выберите марку из списка или сначала заведите её на сайте|BONAVI|false"},
		{"цвет без ё", map[string]Cell{"color": okCell("", "желтый")}, nil,
			"[2]|color|Значения «желтый» нет в списке сайта — выберите значение из списка|Жёлтый|false"},
		{"вид обуви не из списка", map[string]Cell{"kind": okCell("", "Тапки-шмапки")}, nil,
			"[2]|kind|Значения «Тапки-шмапки» нет в списке сайта — выберите значение из списка||false"},
		{"«для детей» строчными", map[string]Cell{"child": okCell("", "нет")}, nil,
			"[2]|child|Значения «нет» нет в списке сайта — выберите значение из списка|Нет|false"},

		// Противоречия «для детей».
		{"детское назначение, не для детей", map[string]Cell{"gender": okCell("", "Детский")}, nil,
			"[2]|child|Назначение — «Детский»" + childNo + "|Да|false"},
		{"«Детский мальчик», не для детей", map[string]Cell{"gender": okCell("", "Детский мальчик")}, nil,
			"[2]|child|Назначение — «Детский мальчик»" + childNo + "|Да|false"},
		{"детская обувь, не для детей", map[string]Cell{"usage": okCell("", "Детская обувь")}, nil,
			"[2]|child|Назначение обуви — «Детская обувь»" + childNo + "|Да|false"},
		{"размеры до 33, не для детей", counts("28-2, 33-4", "1", "6", "6"), nil,
			"[2]|child|Размеры 28–33 — детские" + childNo + "|Да|false"},
		{"один размер 33, не для детей", counts("33-6", "1", "6", "6"), nil, "[2]|child|Размер 33 — детский" + childNo + "|Да|false"},
		{"наибольший 34 — не детские", counts("30-2, 34-4", "1", "6", "6"), nil, ""},
		{"детское назначение и детские размеры — одно замечание", with(counts("28-6", "1", "6", "6"),
			map[string]Cell{"gender": okCell("", "Детский")}), nil, "[2]|child|Назначение — «Детский»" + childNo + "|Да|false"},
		{"размеры от 42, для детей", with(counts("42-2, 44-4", "1", "6", "6"), map[string]Cell{"child": okCell("", "Да")}), nil,
			"[2]|child|Размеры 42–44 — взрослые" + childYes + "|Нет|false"},
		{"наименьший 41 — не взрослые", with(counts("41-2, 44-4", "1", "6", "6"), map[string]Cell{"child": okCell("", "Да")}), nil, ""},
		{"сдвоенный 42-43, для детей", with(counts("42-43-6", "1", "6", "6"), map[string]Cell{"child": okCell("", "Да")}), nil,
			"[2]|child|Размеры 42–43 — взрослые" + childYes + "|Нет|false"},
		{"сдвоенный 41-42, для детей", with(counts("41-42-6", "1", "6", "6"), map[string]Cell{"child": okCell("", "Да")}), nil, ""},

		// Мужское назначение и маленькие размеры.
		{"мужской, размеры до 36", with(counts("35-2, 36-4", "1", "6", "6"), map[string]Cell{"gender": okCell("", "Мужской")}), nil,
			"[2]|gender|Размеры 35–36 — не мужские: проверьте назначение||false"},
		{"мужской, наибольший 37", with(counts("35-2, 37-4", "1", "6", "6"), map[string]Cell{"gender": okCell("", "Мужской")}), nil, ""},
		{"мужской для детей, размер 35", with(counts("35-6", "1", "6", "6"), map[string]Cell{"gender": okCell("", "Мужской"),
			"child": okCell("", "Да")}), nil, ""},
		{"мужской, размер 33 — два поля", with(counts("33-6", "1", "6", "6"), map[string]Cell{"gender": okCell("", "Мужской")}), nil,
			"[2]|child|Размер 33 — детский" + childNo + "|Да|false\n[2]|gender|Размер 33 — не мужской: проверьте назначение||false"},

		// Вид обуви и сезон.
		{"босоножки зимние", usageKind("Босоножки", "Зимняя обувь"), nil,
			"[2]|usage|Вид обуви — «Босоножки», а назначение — «Зимняя обувь»: так не бывает, выберите другое назначение||false"},
		{"сланцы зимние", usageKind("Сланцы (шлепанцы)", "Зимняя обувь"), nil,
			"[2]|usage|Вид обуви — «Сланцы (шлепанцы)», а назначение — «Зимняя обувь»: так не бывает, выберите другое назначение||false"},
		{"валенки летние", usageKind("Валенки", "Летняя обувь"), nil,
			"[2]|usage|Вид обуви — «Валенки», а назначение — «Летняя обувь»: так не бывает, выберите другое назначение||false"},
		{"угги пляжные", usageKind("Угги", "Пляжная обувь"), nil,
			"[2]|usage|Вид обуви — «Угги», а назначение — «Пляжная обувь»: так не бывает, выберите другое назначение||false"},
		{"валенки зимние", usageKind("Валенки", "Зимняя обувь"), nil, ""},
		{"босоножки летние", usageKind("Босоножки", "Летняя обувь"), nil, ""},

		// Количества.
		{"коробки × пары не итого", counts("36-30, 37-30, 38-36", "10", "8", "96"), nil,
			"[2]|totalPairs|Коробок 10 × пар в коробке 8 = 80, а итого 96||false"},
		{"по размерам не итого", counts("36-2, 37-4", "", "", "8"), nil, "[2]|sizes|По размерам 6 пар, а итого 8||false"},
		{"по размерам = итого", counts("36-2, 37-4", "", "", "6"), nil, ""},
		{"по размерам × коробок = итого", counts("36-2, 37-4", "2", "6", "12"), nil, ""},
		{"по размерам × коробок = итого, коробки × пары нет", counts("36-2, 37-4", "2", "5", "12"), nil,
			"[2]|totalPairs|Коробок 2 × пар в коробке 5 = 10, а итого 12||false"},
		{"оба расхождения", counts("36-2, 37-4", "2", "5", "11"), nil,
			"[2]|sizes|По размерам 6 пар, а итого 11||false\n[2]|totalPairs|Коробок 2 × пар в коробке 5 = 10, а итого 11||false"},
		{"сдвоенный размер 40-41-4", counts("40-41-4, 38-2", "1", "6", "6"), nil, ""},
		{"тире и пробелы", counts("36 – 2, 37—4", "1", "6", "6"), nil, ""},
		{"ряд не в виде «36-2»", counts("36/2 37/4", "1", "6", "6"), nil, "[2]|sizes|" + format + "||false"},
		{"одна часть не в виде «36-2» — сумма не сверяется", counts("36-2, 37 4", "", "", "9"), nil, "[2]|sizes|" + format + "||false"},
		// Вид верный, но ряд не читается — молча не проходит.
		{"количество 0", counts("36-0, 37-4", "", "", "4"), nil, "[2]|sizes|" + unread + "||false"},
		{"размер вне 10–50", counts("60-2, 37-4", "", "", "6"), nil, "[2]|sizes|" + unread + "||false"},
		{"«36-41» не сходится с итого", counts("36-41", "", "", "7"), nil, "[2]|sizes|" + unread + "||false"},
		// Размер записан несколько раз: одно замечание по полю, раньше расхождения с итого.
		{"размер дважды", counts("36-2, 36-4", "1", "6", "6"), nil, "[2]|sizes|Размер 36" + repeatOne + "||false"},
		{"размер дважды, сумма не сходится", counts("36-2, 36-4", "", "", "9"), nil, "[2]|sizes|Размер 36" + repeatOne + "||false"},
		{"размер «36» и «36.0»", counts("36-2, 37-1, 36.0-3", "1", "6", "6"), nil, "[2]|sizes|Размер 36" + repeatOne + "||false"},
		{"два размера по несколько раз", counts("36-1, 37-1, 36-1, 37-2, 36-1", "1", "6", "6"), nil,
			"[2]|sizes|Размеры 36, 37 записаны несколько раз — оставьте по одной записи с общим количеством пар||false"},
		{"сдвоенный размер дважды", counts("40-41-2, 40-41-4", "1", "6", "6"), nil, "[2]|sizes|Размер 40-41" + repeatOne + "||false"},
		{"сдвоенный и одиночный — разные размеры", counts("40-41-2, 40-4", "1", "6", "6"), nil, ""},
		{"повтор в ряду не того вида — замечание про вид", counts("36-2, 36-4, 37", "1", "6", "6"), nil, "[2]|sizes|" + format + "||false"},
		// Количество не числом молча не проходит; итого — ещё и от 1: по нему выдаются коды (codesBlock).
		{"итого буквами", counts("36-2, 37-4", "1", "6", "шесть"), nil, "[2]|totalPairs|" + from1 + "«шесть»||false"},
		{"итого с единицей", counts("36-2, 37-4", "1", "6", " 6 пар "), nil, "[2]|totalPairs|" + from1 + "«6 пар»||false"},
		{"итого 0", counts("36-2, 37-4", "1", "6", "0"), nil, "[2]|totalPairs|" + from1 + "«0»||false"},
		{"итого с минусом", counts("36-2, 37-4", "1", "6", "-6"), nil, "[2]|totalPairs|" + from1 + "«-6»||false"},
		{"итого дробное", counts("36-2, 37-4", "1", "6", "6.5"), nil, "[2]|totalPairs|" + from1 + "«6.5»||false"},
		{"итого «6,0» — число", counts("36-2, 37-4", "1", "6", "6,0"), nil, ""},
		{"коробок буквами", counts("36-2, 37-4", "одна", "6", "6"), nil, "[2]|boxes|" + whole + "«одна»||false"},
		{"пар в коробке буквами", counts("36-2, 37-4", "1", "6 шт", "6"), nil, "[2]|pairsPerBox|" + whole + "«6 шт»||false"},
		{"коробок 0 — как пусто", counts("36-2, 37-4", "0", "6", "6"), nil, ""},
		{"все три количества не числа", counts("36-2, 37-4", "а", "б", "в"), nil,
			"[2]|boxes|" + whole + "«а»||false\n[2]|pairsPerBox|" + whole + "«б»||false\n[2]|totalPairs|" + from1 + "«в»||false"},
		{"вопрос в итого не числом", with(counts("36-2, 37-4", "1", "6", ""), map[string]Cell{"totalPairs": {Value: "шесть", Status: StatusAsk}}), nil, ""},
		{"значение с пробелом по краю — в тексте без него", map[string]Cell{"color": okCell("", "Черный ")}, nil,
			"[2]|color|Значения «Черный» нет в списке сайта — выберите значение из списка|Черный|false"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := shoeRow(2, tc.set)
			for _, key := range tc.drop {
				delete(row.Cells, key)
			}
			got := programRemarks([]Row{row})
			merged := mergeRemarks(got)
			if remarkText(merged) != tc.want {
				t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(merged), tc.want)
			}
			// Одна строка: слить нечего, если по каждому полю одно замечание.
			if len(got) != len(merged) {
				t.Errorf("по полю больше одного замечания: %s", remarkText(got))
			}
		})
	}
}

// Строки проверяются каждая сама по себе, у замечания — номер строки файла; одинаковые сливаются уже в mergeRemarks.
func TestProgramRemarksRows(t *testing.T) {
	rows := []Row{
		shoeRow(7, map[string]Cell{"brand": okCell("", "")}),
		shoeRow(3, nil),
		shoeRow(9, map[string]Cell{"brand": okCell("", ""), "kind": {Value: "", Status: StatusAsk}}),
	}
	got := programRemarks(rows)
	if want := "[7]|brand|Поле не заполнено — выберите значение из списка||false\n" +
		"[9]|brand|Поле не заполнено — выберите значение из списка||false"; remarkText(got) != want {
		t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(got), want)
	}
	if programRemarks(nil) != nil {
		t.Error("без строк — замечания")
	}
}

// Один артикул в нескольких строках — одно замечание со всеми этими строками (сравнение без регистра и лишних
// пробелов); пустой артикул и артикул-вопрос в счёт не идут.
func TestProgramRemarksRepeatedArticle(t *testing.T) {
	const repeat = "Артикул повторяется в нескольких строках — проверьте, нет ли ошибки или повтора строки"
	article := func(sourceRow int, value string) Row {
		return shoeRow(sourceRow, map[string]Cell{"article": okCell(value, value)})
	}
	for _, tc := range []struct {
		name string
		rows []Row
		want string
	}{
		{"все артикулы разные", []Row{article(2, "A1"), article(3, "B2"), article(4, "A10")}, ""},
		{"две строки", []Row{article(2, "A1"), article(3, "B2"), article(4, "A1")}, "[2 4]|article|" + repeat + "||false"},
		{"другой регистр и пробелы", []Row{article(2, "F25-Q1"), article(3, " f25-q1 ")}, "[2 3]|article|" + repeat + "||false"},
		{"три строки — одно замечание", []Row{article(5, "A1"), article(3, "A1"), article(4, "A1")}, "[3 4 5]|article|" + repeat + "||false"},
		{"два артикула — два замечания", []Row{article(2, "A1"), article(3, "B2"), article(4, "B2"), article(5, "A1")},
			"[2 5]|article|" + repeat + "||false\n[3 4]|article|" + repeat + "||false"},
		{"пустые артикулы — не повтор", []Row{article(2, ""), article(3, " ")},
			"[2]|article|Поле не заполнено — впишите значение||false\n[3]|article|Поле не заполнено — впишите значение||false"},
		{"артикул-вопрос в счёт не идёт", []Row{article(2, "A1"), shoeRow(3, map[string]Cell{"article": {Value: "A1", Status: StatusAsk}})}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := remarkText(mergeRemarks(programRemarks(tc.rows))); got != tc.want {
				t.Errorf("замечания\n%s\nожидалось\n%s", got, tc.want)
			}
		})
	}
}

// withProgram: замечание ИИ по ячейке, где есть замечание программы, уходит (остальные его строки — остаются);
// по другой строке или другому полю — остаётся; одинаковые замечания программы по разным строкам — одно.
func TestWithProgram(t *testing.T) {
	ai := []Remark{
		{Rows: []int{2, 3}, Field: "usage", Text: "сезон?", Suggestion: "Зимняя обувь", current: "Летняя обувь"},
		{Rows: []int{2}, Field: "color", Text: "цвет?", current: "Черный"},
		{Rows: []int{4}, Field: "usage", Text: "только ИИ", current: "Летняя обувь"},
	}
	program := append([]Remark{
		{Rows: []int{2}, Field: "usage", Text: "программа", current: "Летняя обувь"},
		{Rows: []int{4}, Field: "usage", Text: "программа 4", current: "Летняя обувь"},
	}, programRemarks([]Row{shoeRow(6, map[string]Cell{"brand": okCell("", "")}), shoeRow(5, map[string]Cell{"brand": okCell("", "")})})...)

	got := withProgram(ai, program)
	want := "[2]|color|цвет?||false\n[2]|usage|программа||false\n[3]|usage|сезон?|Зимняя обувь|false\n" +
		"[4]|usage|программа 4||false\n[5 6]|brand|Поле не заполнено — выберите значение из списка||false"
	if remarkText(got) != want {
		t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(got), want)
	}
	if !slices.Equal(ai[0].Rows, []int{2, 3}) || !slices.Equal(ai[2].Rows, []int{4}) {
		t.Errorf("замечания ИИ изменены: %v %v", ai[0].Rows, ai[2].Rows)
	}
	if empty := withProgram(nil, nil); empty == nil || len(empty) != 0 {
		t.Errorf("пусто: %#v", empty)
	}
	if only := withProgram(ai, nil); remarkText(only) != remarkText(mergeRemarks(ai)) {
		t.Errorf("без программы: %s", remarkText(only))
	}
}

// Check с проверкой программой: ИИ выключен — не ошибка, замечания программы, не проверенные ИИ сочетания — в
// skipped; ИИ упал — то же, с причиной; ИИ ответил — его замечания без ячеек программы, skipped в JSON нет.
func TestServiceCheckProgram(t *testing.T) {
	ctx := context.Background()
	// Строки 2 и 4 — одно сочетание без марки; строка 3 — босоножки в зимнем назначении (другое сочетание).
	sandal := shoeRow(3, map[string]Cell{"kind": {Source: "Босоножки женские", Value: "Босоножки", Status: StatusFixed},
		"usage": {Source: "Босоножки женские", Value: "Зимняя обувь", Status: StatusFixed}})
	rows := []Row{shoeRow(2, map[string]Cell{"brand": okCell("", "")}), sandal, shoeRow(4, map[string]Cell{"brand": okCell("", "")})}
	const program = `{"rows":[2,4],"field":"brand","text":"Поле не заполнено — выберите значение из списка","byPhoto":false},` +
		`{"rows":[3],"field":"usage","text":"Вид обуви — «Босоножки», а назначение — «Зимняя обувь»: так не бывает, выберите другое назначение",` +
		`"byPhoto":false}`

	t.Run("ИИ выключен", func(t *testing.T) {
		first, second := &fakeModel{name: "first"}, &fakeModel{name: "second"}
		response, err := fakeService(&memoryRepository{}, first, second).Check(ctx, rows, nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(response)
		if want := `{"remarks":[` + program + `],"checked":0,"ai":{"used":[],"error":"ИИ выключен","skipped":2},"stale":false}`; string(data) != want {
			t.Errorf("ответ\n%s\nожидалось\n%s", data, want)
		}
		if first.checkCalls+second.checkCalls != 0 {
			t.Errorf("запросов %d/%d", first.checkCalls, second.checkCalls)
		}
	})

	t.Run("ИИ упал", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: func([]checkItem) (string, error) { return "", errors.New("boom") }}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, rows, nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(response)
		if want := `{"remarks":[` + program + `],"checked":0,"ai":{"used":[],"error":"first: Не удалось получить ответ ИИ","skipped":2},"stale":false}`; string(data) != want {
			t.Errorf("ответ\n%s\nожидалось\n%s", data, want)
		}
	})

	t.Run("ИИ ответил", func(t *testing.T) {
		model := &fakeModel{name: "first", configured: true, check: answerEach("")}
		response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, rows, nil, 0, "", "")
		if err != nil {
			t.Fatal(err)
		}
		// Замечание ИИ по сезону строки 3 вытеснено программой, по строкам 2 и 4 — осталось.
		want := "[2 4]|brand|Поле не заполнено — выберите значение из списка||false\n[2 4]|usage|замечание: Кроссовки летние женские||false\n" +
			"[3]|usage|Вид обуви — «Босоножки», а назначение — «Зимняя обувь»: так не бывает, выберите другое назначение||false"
		if remarkText(response.Remarks) != want {
			t.Errorf("замечания\n%s\nожидалось\n%s", remarkText(response.Remarks), want)
		}
		data, _ := json.Marshal(response.AI)
		if response.Checked != 2 || response.AI.Skipped != 0 || string(data) != `{"used":["first"],"error":""}` {
			t.Errorf("проверено %d, ai %s", response.Checked, data)
		}
	})
}

// AI.Skipped при работавшем ИИ — сочетания упавших пачек и сверх checkLimit; checked + skipped — все сочетания.
func TestServiceCheckSkipped(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name                   string
		rows                   int
		check                  func([]checkItem) (string, error)
		wantChecked, wantSkips int
		wantError              string
	}{
		{"сбой одной пачки", 45, answerEach("товар 25"), 25, 20, "first: Не удалось получить ответ ИИ"},
		{"больше 600 сочетаний", 605, nil, 600, 5, "разных сочетаний 605 — проверены первые 600"},
		{"все проверены", 3, nil, 3, 0, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := &fakeModel{name: "first", configured: true, check: tc.check}
			response, err := fakeService(&memoryRepository{}, model, &fakeModel{name: "second"}).Check(ctx, namedRows(tc.rows), nil, 0, "", "")
			if err != nil {
				t.Fatal(err)
			}
			if response.Checked != tc.wantChecked || response.AI.Skipped != tc.wantSkips || response.AI.Error != tc.wantError {
				t.Errorf("проверено %d, ai %+v", response.Checked, response.AI)
			}
			if data, _ := json.Marshal(response.AI); tc.wantSkips == 0 && strings.Contains(string(data), "skipped") {
				t.Errorf("skipped при полной проверке: %s", data)
			}
		})
	}
}

// Замечания по текстовому полю (артикул) не сливаются по строкам: у каждой строки своё значение; по полю-списку — сливаются.
func TestMergeRemarksTextFieldPerRow(t *testing.T) {
	got := mergeRemarks([]Remark{
		{Rows: []int{2}, Field: "article", Text: "пусто"}, {Rows: []int{3}, Field: "article", Text: "пусто"},
		{Rows: []int{2}, Field: "color", Text: "пусто"}, {Rows: []int{3}, Field: "color", Text: "пусто"},
	})
	var seen []string
	for _, remark := range got {
		seen = append(seen, fmt.Sprint(remark.Field, remark.Rows))
	}
	if want := "article[2] color[2 3] article[3]"; strings.Join(seen, " ") != want {
		t.Errorf("замечания %v, ожидалось %s", seen, want)
	}
}
