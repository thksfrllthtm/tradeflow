package marking

import (
	"slices"
	"strings"
	"testing"
)

// dictCase — want: значение|статус|вариант1;вариант2 (варианты необязательны, "-" — без вариантов).
type dictCase struct {
	name string
	cell Cell
	want string
}

func runDict(t *testing.T, cases []dictCase) {
	t.Helper()
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			parts := strings.Split(tc.want, "|")
			if tc.cell.Value != parts[0] || tc.cell.Status != parts[1] {
				t.Errorf("%q/%s, ожидалось %q/%s (%+v)", tc.cell.Value, tc.cell.Status, parts[0], parts[1], tc.cell)
			}
			if len(parts) > 2 {
				var want []string
				if parts[2] != "-" {
					want = strings.Split(parts[2], ";")
				}
				if !slices.Equal(tc.cell.Options, want) {
					t.Errorf("варианты %v, ожидались %v", tc.cell.Options, want)
				}
			}
		})
	}
}

func TestMaterialDictionary(t *testing.T) {
	runDict(t, []dictCase{
		// «Кожа» есть в списке сайта, но какая именно — решает человек.
		{"кожа", material("upper", "кожа", nil), "|ask|Кожа;Натуральная кожа"},
		{"Кожа как в списке", material("upper", "Кожа", nil), "|ask|Кожа;Натуральная кожа"},
		{"КОЖА в подкладке", material("lining", "КОЖА", nil), "|ask|Кожа;Натуральная кожа"},
		{"кожа-текстиль", material("upper", "кожа-текстиль", nil), "|ask|Комбинированный;Кожа;Текстиль"},
		{"эва+тпр", material("sole", "эва+тпр", nil), "|ask|Комбинированный;Термопластичный эластомер"},
		{"Микрофибра+Сетка", material("upper", "Микрофибра+Сетка", nil), "|ask|Комбинированный;Микрофибра"},
		{"Нат.кожа", material("upper", "Нат.кожа", nil), "Натуральная кожа|fixed"},
		{"иск. кожа", material("upper", "иск. кожа", nil), "Искусственная кожа|fixed"},
		{"ПУ", material("sole", "ПУ", nil), "Полиуретан|fixed"},
		{"пвх", material("sole", "пвх", nil), "Поливинилхлорид|fixed"},
		{"тэп", material("sole", "тэп", nil), "Термопластичный эластомер|fixed"},
		{"Текстиль как в списке", material("upper", "Текстиль", nil), "Текстиль|ok"},
		{"текстиль строчными", material("upper", "текстиль", nil), "Текстиль|fixed"},
		{"Без подкладки", material("lining", "без.под", nil), "Без подкладки|fixed"},
		// ПУ в верхе и подкладке — и полиуретан, и искусственная кожа; в подошве — полиуретан.
		{"ПУ в верхе", material("upper", "ПУ", nil), "|ask|Искусственная кожа;Полиуретан"},
		{"pu в верхе", material("upper", "pu", nil), "|ask|Искусственная кожа;Полиуретан"},
		{"ПУ в подкладке", material("lining", "ПУ", nil), "|ask|Искусственная кожа;Полиуретан"},
		{"PU в подкладке", material("lining", "PU", nil), "|ask|Искусственная кожа;Полиуретан"},
		{"pu в подошве", material("sole", "pu", nil), "Полиуретан|fixed"},
		{"毛 в подкладке", material("lining", "毛", nil), "|ask|Мех;Шерсть"},
		{"毛 в верхе — ни меха, ни шерсти в списке", material("upper", "毛", nil), "|pending"},
		{"Мех нет в списке подошвы", material("sole", "натуральный мех", nil), "|pending"},
		{"пусто", material("upper", "  ", nil), "|ask|-"},
		{"неизвестный", material("lining", "Экокожа", nil), "|pending"},
	})
}

func TestColorDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"опечатка", color("коричиневый", nil), "Коричневый|fixed"},
		{"чёрный", color("чёрный", nil), "Черный|fixed"},
		{"СИНИЙ", color("СИНИЙ", nil), "Синий|fixed"},
		{"Черный как в списке", color("Черный", nil), "Черный|ok"},
		{"灰", color("灰", nil), "Серый|fixed"},
		{"灰色", color("灰色", nil), "Серый|fixed"},
		{"白", color("白", nil), "Белый|fixed"},
		{"深灰", color("深灰", nil), "Темно-серый|fixed"},
		{"蓝", color("蓝", nil), "|ask|Синий;Голубой"},
		{"蓝色", color("蓝色", nil), "|ask|Синий;Голубой"},
		{"мульти", color("мульти", nil), "Разноцветный|fixed"},
		{"короткое без опечатки", color("сини", nil), "|pending"},
		{"пусто", color("", nil), "|ask|-"},
	})
}

func TestBrandDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"PROVOKATOR при наличии ProvokatoR", brand("PROVOKATOR", nil), "PROVOKATOR|ok"},
		{"ProvokatoR", brand("ProvokatoR", nil), "ProvokatoR|ok"},
		{"регистр не совпал ни с одной", brand("provokator", nil), "|ask|PROVOKATOR;ProvokatoR"},
		{"bonavi", brand("bonavi", nil), "BONAVI|fixed"},
		{"неизвестная марка", brand("Неизвестная марка", nil), "|ask|-"},
		{"короткая неизвестная", brand("XYZ", nil), "|ask|-"},
		{"пусто", brand("", nil), "|ask|-"},
	})
}

// Марка идёт на этикетку: похожая на марку сайта не исправляется молча, а предлагается вариантом.
func TestBrandNearIsQuestion(t *testing.T) {
	cell := brand("SpringWay", nil)
	if cell.Status != StatusAsk || cell.Value != "" || !slices.Contains(cell.Options, "SprincWay") ||
		!strings.Contains(cell.Note, "заведите её на сайте") || cell.Source != "SpringWay" {
		t.Errorf("SpringWay: %+v", cell)
	}
	result := parseRows(t, [][]any{
		{"Артикул", "Марка", "Наименование"},
		{"W1", "SpringWay", "Туфли женские"},
	}, nil)
	checkCell(t, "W1/brand", findRow(t, result, "W1").Cells["brand"], "|ask|заведите её на сайте")
	for _, p := range result.Pending() {
		if p.Field == "brand" {
			t.Errorf("марка в Pending: %+v", p)
		}
	}
}

func TestGenderDictionary(t *testing.T) {
	cases := []struct{ source, gender, child string }{
		{"Ж", "Женский|fixed", "Нет|fixed"},
		{"жен.", "Женский|fixed", "Нет|fixed"},
		{"Женский", "Женский|ok", "Нет|fixed"},
		{"Мужское", "Мужской|fixed", "Нет|fixed"},
		{"м", "Мужской|fixed", "Нет|fixed"},
		{"унисекс", "Унисекс|fixed", "Нет|fixed"},
		{"мал.", "Детский мальчик|fixed", "Да|fixed"},
		{"детские для мальчиков", "Детский мальчик|fixed", "Да|fixed"},
		{"дев.", "|ask|Детский", "Да|fixed"},
		{"女", "Женский|fixed", "Нет|fixed"},
		{"男童", "Детский мальчик|fixed", "Да|fixed"},
		{"Кроссовки летние женские", "Женский|fixed", "Нет|fixed"},
		{"жен/муж", "|ask|-", "|ask|-"},
		{"", "|ask|-", "|ask|-"},
		{"Туфли", "|ask|-", "|ask|-"},
	}
	var dict []dictCase
	for _, tc := range cases {
		gender, child := genderCells(tc.source, true, nil)
		dict = append(dict, dictCase{tc.source + "/gender", gender, tc.gender}, dictCase{tc.source + "/child", child, tc.child})
	}
	runDict(t, dict)
}

func TestKindAndUsageDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"Кроссовки летние женские", kind("Кроссовки летние женские", nil), "Кроссовки|fixed"},
		{"Полуботинки(лоферы)", kind("Полуботинки(лоферы)", nil), "|ask|Полуботинки;Лоферы"},
		{"Кроссовки высокие", kind("Кроссовки высокие", nil), "Кроссовки высокие|ok"},
		{"Туфли-лодочки", kind("Туфли-лодочки женские", nil), "Туфли-лодочки|fixed"},
		{"Ботинки не в Полуботинки", kind("Полуботинки мужские", nil), "Полуботинки|fixed"},
		{"без вида", kind("Обувь женская", nil), "|pending"},
		{"нет наименования", kind("", nil), "|ask|-"},
		{"usage летн", usage("Кроссовки летние женские", "Нет", nil), "Летняя обувь|fixed"},
		{"usage зимн", usage("Сапоги зимние", "Нет", nil), "Зимняя обувь|fixed"},
		{"usage демисез", usage("Ботинки демисезонные", "Нет", nil), "Весенне-осенняя обувь|fixed"},
		{"usage как в списке", usage("Летняя обувь", "Нет", nil), "Летняя обувь|ok"},
		{"usage детская", usage("Кеды", "Да", nil), "Детская обувь|fixed"},
		{"usage без признака", usage("Кроссовки женские", "Нет", nil), "|pending"},
		{"usage нет наименования", usage("", "Нет", nil), "|ask|-"},
	})
}

func TestUsageSeason(t *testing.T) {
	runDict(t, []dictCase{
		{"два сезона", usage("Сапоги зимние/демисезонные", "Нет", nil), "|ask|Зимняя обувь;Весенне-осенняя обувь"},
		{"5-летних — не лето", usage("Кеды для 5-летних", "Нет", nil), "|pending"},
		{"5-летних детские", usage("Кеды для 5-летних", "Да", nil), "Детская обувь|fixed"},
		{"весенне-осенние — один сезон", usage("Ботинки весенне-осенние", "Нет", nil), "Весенне-осенняя обувь|fixed"},
		{"летние женские", usage("Кроссовки летние женские", "Нет", nil), "Летняя обувь|fixed"},
		// «для детей» не решено (child ask, значение пустое) — детской обувью не считаем.
		{"child не решён", usage("Туфли малиновые", "", nil), "|pending"},
	})
	if cell := usage("Сапоги зимние/демисезонные", "Нет", nil); cell.Note != "в наименовании два сезона" {
		t.Errorf("заметка %q", cell.Note)
	}
}

// Решение человека важнее словаря; ключ — NormKey; решение другого поля или не из списка не применяется.
func TestLearnedOverridesDictionary(t *testing.T) {
	learned := map[string]string{
		learnedKey("upper", "кожа"):                     "Натуральная кожа",
		"lining\x00экокожа":                             "Искусственная кожа",
		learnedKey("sole", "кожа"):                      "Кожа крокодила", // нет в списке сайта
		learnedKey("color", "灰"):                        "Темно-серый",
		learnedKey("brand", "Провокатор"):               "PROVOKATOR",
		learnedKey("kind", "Полуботинки(лоферы)"):       "Лоферы",
		learnedKey("usage", "Полуботинки(лоферы)"):      "Повседневная обувь",
		learnedKey("gender", "дев."):                    "Детский",
		learnedKey("child", "Кроссовки летние женские"): "Да",
	}
	gender, _ := genderCells("дев.", true, learned)
	_, child := genderCells("Кроссовки летние женские", false, learned)
	runDict(t, []dictCase{
		{"кожа в верхе", material("upper", "кожа", learned), "Натуральная кожа|fixed"},
		{"Экокожа в подкладке", material("lining", "Экокожа", learned), "Искусственная кожа|fixed"},
		{"ЭкоКожа с пробелом", material("lining", "  ЭкоКожа ", learned), "Искусственная кожа|fixed"},
		{"решение другого поля", material("upper", "Экокожа", learned), "|pending"},
		{"значение не из списка", material("sole", "кожа", learned), "|ask|Кожа;Натуральная кожа"},
		{"цвет", color("灰", learned), "Темно-серый|fixed"},
		{"марка", brand("ПРОВОКАТОР", learned), "PROVOKATOR|fixed"},
		{"вид обуви", kind("Полуботинки(лоферы)", learned), "Лоферы|fixed"},
		{"назначение", usage("Полуботинки(лоферы)", "Нет", learned), "Повседневная обувь|fixed"},
		{"пол", gender, "Детский|fixed"},
		{"для детей", child, "Да|fixed"},
	})
	if cell := material("upper", "кожа", learned); cell.Note != "по прошлому решению" || cell.Source != "кожа" {
		t.Errorf("заметка и источник: %+v", cell)
	}
	// Решение из памяти помечено «решение» (не «человек» — так помечает правки сам frontend) — frontend даёт его изменить.
	for name, cell := range map[string]Cell{
		"материал": material("upper", "кожа", learned), "цвет": color("灰", learned), "марка": brand("ПРОВОКАТОР", learned),
		"вид": kind("Полуботинки(лоферы)", learned), "назначение": usage("Полуботинки(лоферы)", "Нет", learned),
		"пол": gender, "для детей": child,
	} {
		if cell.By != "решение" || cell.Status != StatusFixed {
			t.Errorf("%s: by %q, статус %s", name, cell.By, cell.Status)
		}
	}
	if cell := material("upper", "Нат.кожа", nil); cell.By != "" {
		t.Errorf("словарное значение с by %q", cell.By)
	}
	if NormKey(" ЭкоКожа  ") != "экокожа" || NormKey("Чёрный   Цвет") != "черный цвет" {
		t.Errorf("NormKey: %q, %q", NormKey(" ЭкоКожа  "), NormKey("Чёрный   Цвет"))
	}

	// То же через Parse: learned важнее словаря во всех строках.
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование", "Материал верха", "Материал подкладки"},
		{"L1", "Туфли женские", "кожа", "Экокожа"},
		{"L2", "Туфли женские", "Кожа", "ЭКОКОЖА"},
	}, learned)
	for _, article := range []string{"L1", "L2"} {
		row := findRow(t, result, article)
		checkCell(t, article+"/upper", row.Cells["upper"], "Натуральная кожа|fixed|по прошлому решению")
		checkCell(t, article+"/lining", row.Cells["lining"], "Искусственная кожа|fixed|по прошлому решению")
		for _, field := range []string{"upper", "lining"} {
			if by := row.Cells[field].By; by != "решение" {
				t.Errorf("%s/%s: by %q, ожидалось «решение»", article, field, by)
			}
		}
	}
}

// Значения Cell.By — часть контракта с frontend и сохранённых таблиц: менять нельзя.
func TestByValues(t *testing.T) {
	if ByHuman != "человек" || ByLearned != "решение" || ByCalc != "расчёт" {
		t.Errorf("ByHuman %q, ByLearned %q, ByCalc %q", ByHuman, ByLearned, ByCalc)
	}
}

func TestFields(t *testing.T) {
	fields := Fields()
	var keys []string
	for _, field := range fields {
		keys = append(keys, field.Key)
		if list := Options(field.Key) != nil; list != (len(field.Options) > 0) {
			t.Errorf("%s: варианты %d", field.Key, len(field.Options))
		}
	}
	want := []string{"brand", "article", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "heel",
		"sizes", "boxes", "pairsPerBox", "totalPairs"}
	if !slices.Equal(keys, want) {
		t.Errorf("поля %v", keys)
	}
	fields[0].Options[0] = "испорчено"
	if Options("brand")[0] == "испорчено" {
		t.Error("Fields отдаёт общий срез вариантов")
	}
}

// Пол — только целыми словами: «малиновые» начинается с «мал», «девять» — с «дев», «деталями» — с «дет»,
// но это не обувь для детей.
func TestGenderIgnoresColorWords(t *testing.T) {
	cases := []struct {
		source        string
		column        bool
		gender, child string
	}{
		{"Туфли малиновые", false, "|ask|-", "|ask|-"},
		{"Кеды девять дыр", false, "|ask|-", "|ask|-"},
		{"Кроссовки с отражающими деталями", false, "|ask|-", "|ask|-"},
		{"Ботинки маломерят", false, "|ask|-", "|ask|-"},
		{"Туфли женские малиновые", false, "Женский|fixed", "Нет|fixed"},
		// Одиночные «м» и «ж» — пол только в столбце «пол».
		{"Туфли м", false, "|ask|-", "|ask|-"},
		{"Туфли ж", false, "|ask|-", "|ask|-"},
		{"м", true, "Мужской|fixed", "Нет|fixed"},
		{"ж", true, "Женский|fixed", "Нет|fixed"},
		{"Кроссовки мал.", false, "|ask|-", "|ask|-"}, // в наименовании «мал.» бывает и «мал. размер»
		{"мал.", true, "Детский мальчик|fixed", "Да|fixed"},
		{"Кроссовки для мальчиков", false, "Детский мальчик|fixed", "Да|fixed"},
		{"для мальчиков", true, "Детский мальчик|fixed", "Да|fixed"},
		{"男童", false, "Детский мальчик|fixed", "Да|fixed"},
		{"Кроссовки дев.", false, "|ask|Детский", "Да|fixed"},
		{"女童", true, "|ask|Детский", "Да|fixed"},
		{"女童", false, "|ask|Детский", "Да|fixed"},
		{"Кроссовки для мальчиков и девочек", false, "|ask|-", "|ask|-"},
	}
	var dict []dictCase
	for _, tc := range cases {
		gender, child := genderCells(tc.source, tc.column, nil)
		name := tc.source
		if tc.column {
			name += " (столбец)"
		}
		dict = append(dict, dictCase{name + "/gender", gender, tc.gender}, dictCase{name + "/child", child, tc.child})
	}
	runDict(t, dict)
}

// Без столбца пола пол — по наименованию; не нашёлся — для детей не решено, и назначение не «Детская обувь».
func TestParseGenderFromName(t *testing.T) {
	result := parseRows(t, [][]any{
		{"Артикул", "Наименование"},
		{"G1", "Туфли малиновые"},
		{"G2", "Туфли женские малиновые"},
		{"G3", "Кеды для мальчиков"},
		{"G4", "Туфли м"},
	}, nil)
	want := map[string]map[string]string{
		"G1": {"gender": "|ask", "child": "|ask", "usage": "|pending"},
		"G2": {"gender": "Женский|fixed", "child": "Нет|fixed", "usage": "|pending"},
		"G3": {"gender": "Детский мальчик|fixed", "child": "Да|fixed", "usage": "Детская обувь|fixed"},
		"G4": {"gender": "|ask", "child": "|ask", "usage": "|pending"},
	}
	for article, fields := range want {
		row := findRow(t, result, article)
		for field, w := range fields {
			checkCell(t, article+"/"+field, row.Cells[field], w)
		}
	}
}
