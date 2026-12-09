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
		{"кожа", material("upper", "кожа"), "|ask|Кожа;Натуральная кожа"},
		{"Кожа как в списке", material("upper", "Кожа"), "|ask|Кожа;Натуральная кожа"},
		{"КОЖА в подкладке", material("lining", "КОЖА"), "|ask|Кожа;Натуральная кожа"},
		{"кожа-текстиль", material("upper", "кожа-текстиль"), "|ask|Комбинированный;Кожа;Текстиль"},
		{"эва+тпр", material("sole", "эва+тпр"), "|ask|Комбинированный;Полимер;Термопластичный эластомер"},
		{"Микрофибра+Сетка", material("upper", "Микрофибра+Сетка"), "|ask|Комбинированный;Микрофибра"},
		{"Нат.кожа", material("upper", "Нат.кожа"), "Натуральная кожа|fixed"},
		{"иск. кожа", material("upper", "иск. кожа"), "Искусственная кожа|fixed"},
		{"ПУ", material("sole", "ПУ"), "Полиуретан|fixed"},
		{"пвх", material("sole", "пвх"), "Поливинилхлорид|fixed"},
		{"тэп", material("sole", "тэп"), "Термопластичный эластомер|fixed"},
		{"Текстиль как в списке", material("upper", "Текстиль"), "Текстиль|ok"},
		{"текстиль строчными", material("upper", "текстиль"), "Текстиль|fixed"},
		{"Без подкладки", material("lining", "без.под"), "Без подкладки|fixed"},
		// ПУ в верхе и подкладке — и полиуретан, и искусственная кожа; в подошве — полиуретан.
		{"ПУ в верхе", material("upper", "ПУ"), "|ask|Искусственная кожа;Полиуретан"},
		{"pu в верхе", material("upper", "pu"), "|ask|Искусственная кожа;Полиуретан"},
		{"ПУ в подкладке", material("lining", "ПУ"), "|ask|Искусственная кожа;Полиуретан"},
		{"PU в подкладке", material("lining", "PU"), "|ask|Искусственная кожа;Полиуретан"},
		{"pu в подошве", material("sole", "pu"), "Полиуретан|fixed"},
		{"毛 в подкладке", material("lining", "毛"), "|ask|Мех;Шерсть"},
		{"毛 в верхе — ни меха, ни шерсти в списке", material("upper", "毛"), "|pending"},
		{"Мех нет в списке подошвы", material("sole", "натуральный мех"), "|pending"},
		{"пусто", material("upper", "  "), "|ask|-"},
		{"неизвестный", material("lining", "Флис"), "|pending"},
	})
}

func TestColorDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"опечатка", color("коричиневый"), "Коричневый|fixed"},
		{"чёрный", color("чёрный"), "Черный|fixed"},
		{"СИНИЙ", color("СИНИЙ"), "Синий|fixed"},
		{"Черный как в списке", color("Черный"), "Черный|ok"},
		{"灰", color("灰"), "Серый|fixed"},
		{"灰色", color("灰色"), "Серый|fixed"},
		{"白", color("白"), "Белый|fixed"},
		{"深灰", color("深灰"), "Темно-серый|fixed"},
		{"蓝", color("蓝"), "|ask|Синий;Голубой"},
		{"蓝色", color("蓝色"), "|ask|Синий;Голубой"},
		{"мульти", color("мульти"), "Разноцветный|fixed"},
		{"короткое без опечатки", color("сини"), "|pending"},
		{"пусто", color(""), "|ask|-"},
	})
}

func TestBrandDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"PROVOKATOR при наличии ProvokatoR", brand("PROVOKATOR"), "PROVOKATOR|ok"},
		{"ProvokatoR", brand("ProvokatoR"), "ProvokatoR|ok"},
		{"регистр не совпал ни с одной", brand("provokator"), "|ask|PROVOKATOR;ProvokatoR"},
		{"bonavi", brand("bonavi"), "BONAVI|fixed"},
		{"неизвестная марка", brand("Неизвестная марка"), "|ask|-"},
		{"короткая неизвестная", brand("XYZ"), "|ask|-"},
		{"пусто", brand(""), "|ask|-"},
	})
}

// Марка идёт на этикетку: похожая на марку сайта не исправляется молча, а предлагается вариантом.
func TestBrandNearIsQuestion(t *testing.T) {
	cell := brand("SpringWay")
	if cell.Status != StatusAsk || cell.Value != "" || !slices.Contains(cell.Options, "SprincWay") ||
		!strings.Contains(cell.Note, "заведите её на сайте") || cell.Source != "SpringWay" {
		t.Errorf("SpringWay: %+v", cell)
	}
	result := parseRows(t, [][]any{
		{"Артикул", "Марка", "Наименование"},
		{"W1", "SpringWay", "Туфли женские"},
	})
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
		gender, child := genderCells(tc.source, true)
		dict = append(dict, dictCase{tc.source + "/gender", gender, tc.gender}, dictCase{tc.source + "/child", child, tc.child})
	}
	runDict(t, dict)
}

func TestKindAndUsageDictionary(t *testing.T) {
	runDict(t, []dictCase{
		{"Кроссовки летние женские", kind("Кроссовки летние женские"), "Кроссовки|fixed"},
		{"Полуботинки(лоферы)", kind("Полуботинки(лоферы)"), "|ask|Полуботинки;Лоферы"},
		{"Кроссовки высокие", kind("Кроссовки высокие"), "Кроссовки высокие|ok"},
		{"Туфли-лодочки", kind("Туфли-лодочки женские"), "Туфли-лодочки|fixed"},
		{"Ботинки не в Полуботинки", kind("Полуботинки мужские"), "Полуботинки|fixed"},
		{"без вида", kind("Обувь женская"), "|pending"},
		{"нет наименования", kind(""), "|ask|-"},
		{"usage летн", usage("Кроссовки летние женские", "Нет"), "Летняя обувь|fixed"},
		{"usage зимн", usage("Сапоги зимние", "Нет"), "Зимняя обувь|fixed"},
		{"usage демисез", usage("Ботинки демисезонные", "Нет"), "Весенне-осенняя обувь|fixed"},
		{"usage как в списке", usage("Летняя обувь", "Нет"), "Летняя обувь|ok"},
		{"usage детская", usage("Кеды", "Да"), "Детская обувь|fixed"},
		{"usage без признака", usage("Кроссовки женские", "Нет"), "|pending"},
		{"usage нет наименования", usage("", "Нет"), "|ask|-"},
	})
}

func TestUsageSeason(t *testing.T) {
	runDict(t, []dictCase{
		{"два сезона", usage("Сапоги зимние/демисезонные", "Нет"), "|ask|Зимняя обувь;Весенне-осенняя обувь"},
		{"5-летних — не лето", usage("Кеды для 5-летних", "Нет"), "|pending"},
		{"5-летних детские", usage("Кеды для 5-летних", "Да"), "Детская обувь|fixed"},
		{"весенне-осенние — один сезон", usage("Ботинки весенне-осенние", "Нет"), "Весенне-осенняя обувь|fixed"},
		{"летние женские", usage("Кроссовки летние женские", "Нет"), "Летняя обувь|fixed"},
		// «для детей» не решено (child ask, значение пустое) — детской обувью не считаем.
		{"child не решён", usage("Туфли малиновые", ""), "|pending"},
	})
	if cell := usage("Сапоги зимние/демисезонные", "Нет"); cell.Note != "в наименовании два сезона" {
		t.Errorf("заметка %q", cell.Note)
	}
}

// NormKey — нижний регистр, ё→е, без лишних пробелов; словарное значение без пометки by.
func TestNormKey(t *testing.T) {
	if cell := material("upper", "Нат.кожа"); cell.By != "" {
		t.Errorf("словарное значение с by %q", cell.By)
	}
	if NormKey(" ЭкоКожа  ") != "экокожа" || NormKey("Чёрный   Цвет") != "черный цвет" {
		t.Errorf("NormKey: %q, %q", NormKey(" ЭкоКожа  "), NormKey("Чёрный   Цвет"))
	}
}

// Значения Cell.By — часть контракта с frontend и сохранённых таблиц: менять нельзя.
func TestByValues(t *testing.T) {
	if ByHuman != "человек" || ByCalc != "расчёт" {
		t.Errorf("ByHuman %q, ByCalc %q", ByHuman, ByCalc)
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
	want := []string{"brand", "article", "name", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "heel",
		"sizes", "boxes", "pairsPerBox", "totalPairs", "circulationMark", "conformityMark", "document", "producer", "kpved", "tnved", "gpc"}
	if !slices.Equal(keys, want) {
		t.Errorf("поля %v", keys)
	}
	for i, field := range fields {
		if field.Rule != (i >= 18) {
			t.Errorf("%s: rule %v", field.Key, field.Rule)
		}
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
		gender, child := genderCells(tc.source, tc.column)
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
	})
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

// Ячейки на двух-трёх языках: части решаются по отдельности, согласные — одно значение, противоречивые — вопрос.
func TestBilingualCells(t *testing.T) {
	runDict(t, []dictCase{
		{"黑色 чер", color("黑色 чер"), "Черный|fixed"},
		{"чер 黑色", color("чер 黑色"), "Черный|fixed"},
		{"棕色 кор", color("棕色 кор"), "Коричневый|fixed"},
		{"ЧЁРНЫЙ BLACK 黑色", color("ЧЁРНЫЙ BLACK 黑色"), "Черный|fixed"},
		{"белый 黑色 — противоречие", color("белый 黑色"), "|ask|Белый;Черный"},
		{"чер-бел 黑白", color("чер-бел 黑白"), "Черный/белый|fixed"},
		{"резина 橡胶底", material("sole", "резина 橡胶底"), "Резина|fixed"},
		{"кожа皮", material("upper", "кожа皮"), "|ask|Кожа;Натуральная кожа"},
		{"кожа LEATHER", material("upper", "кожа LEATHER"), "|ask|Кожа;Натуральная кожа"},
		{"PIGSKIN КОЖА （猪皮）", material("upper", "PIGSKIN КОЖА （猪皮）"), "|ask|Кожа;Натуральная кожа"},
		{"байка绒里", material("lining", "байка绒里"), "Байка|fixed"},
		{"нат мех 真毛", material("lining", "нат мех 真毛"), "Мех|fixed"},
		{"超纤 иск кожа", material("upper", "超纤 иск кожа"), "Искусственная кожа|fixed"},
		{"резина 皮 — противоречие", material("sole", "резина 皮"), "|ask|Резина;Кожа;Натуральная кожа"},
		{"части не решились", material("upper", "сетка MESH"), "|pending"},
		// С разделителем «/», «,», «-», «+» — двуязычная ячейка, только если все части решились и согласны; иначе
		// составной материал или пара цветов.
		{"Текстиль/EVA — составной", material("upper", "Текстиль/EVA"), "|ask|Комбинированный;Текстиль"},
		{"Текстиль/PVC — части противоречат", material("upper", "Текстиль/PVC"), "|ask|Комбинированный;Текстиль;Поливинилхлорид"},
		{"Текстиль, EVA", material("upper", "Текстиль, EVA"), "|ask|Комбинированный;Текстиль"},
		{"резина-皮", material("sole", "резина-皮"), "|ask|Комбинированный;Резина"},
		{"Черный/Blue", color("Черный/Blue"), "|pending"},
		{"Черный, Blue", color("Черный, Blue"), "|pending"},
	})
	if cell := color("黑色 чер"); cell.Source != "黑色 чер" {
		t.Errorf("источник %q", cell.Source)
	}
}

func TestColorRules(t *testing.T) {
	runDict(t, []dictCase{
		{"чер", color("чер"), "Черный|fixed"},
		{"черн", color("черн"), "Черный|fixed"},
		{"чёр", color("чёр"), "Черный|fixed"},
		{"чер.", color("чер."), "Черный|fixed"},
		{"кор", color("кор"), "Коричневый|fixed"},
		{"корич.", color("корич."), "Коричневый|fixed"},
		{"бел", color("бел"), "Белый|fixed"},
		{"беж", color("беж"), "Бежевый|fixed"},
		{"крас", color("крас"), "Красный|fixed"},
		{"красн", color("красн"), "Красный|fixed"},
		{"роз", color("роз"), "Розовый|fixed"},
		{"сер", color("сер"), "Серый|fixed"},
		{"син", color("син"), "Синий|fixed"},
		{"зел", color("зел"), "Зелёный|fixed"},
		{"борд", color("борд"), "Бордовый|fixed"},
		{"гол", color("гол"), "Голубой|fixed"},
		{"шоколад", color("шоколад"), "Шоколадный|fixed"},
		{"т.корич", color("т.корич"), "Темно-коричневый|fixed"},
		{"т-корич", color("т-корич"), "Темно-коричневый|fixed"},
		{"т. корич", color("т. корич"), "Темно-коричневый|fixed"},
		{"Чер-бел", color("Чер-бел"), "Черный/белый|fixed"},
		{"Белый/серый", color("Белый/серый"), "Белый/серый|ok"},
		{"бел/сер", color("бел/сер"), "Белый/серый|fixed"},
		{"пары нет в списке", color("бел-крас"), "|pending"},
		{"Темно-коричневый как в списке", color("Темно-коричневый"), "Темно-коричневый|ok"},
		{"Коричневый темный", color("Коричневый темный"), "Темно-коричневый|fixed"},
		{"серый светлый", color("серый светлый"), "Светло-серый|fixed"},
		{"темный зеленый", color("темный зеленый"), "Темно-зеленый|fixed"},
		{"варианта нет в списке", color("красный темный"), "|pending"},
		{"咖色", color("咖色"), "Коричневый|fixed"},
		{"咖", color("咖"), "Коричневый|fixed"},
		{"深棕", color("深棕"), "Темно-коричневый|fixed"},
		{"杏色", color("杏色"), "Бежевый|fixed"},
		{"酒红色", color("酒红色"), "Бордовый|fixed"},
	})
}

func TestMaterialRules(t *testing.T) {
	runDict(t, []dictCase{
		// ЭВА — «Полимер» только в подошве: в списках верха и подкладки его нет.
		{"эва в подошве", material("sole", "эва"), "Полимер|fixed"},
		{"EVA в подошве", material("sole", "EVA"), "Полимер|fixed"},
		{"э.в.а", material("sole", "э.в.а"), "Полимер|fixed"},
		{"乙烯-醋酸乙烯共聚物-EVA", material("sole", "乙烯-醋酸乙烯共聚物-EVA"), "Полимер|fixed"},
		{"эва в верхе", material("upper", "эва"), "|pending"},
		{"эва в подкладке", material("lining", "ЭВА"), "|pending"},
		{"rubber", material("sole", "rubber"), "Резина|fixed"},
		{"резинового", material("sole", "резинового"), "Резина|fixed"},
		{"резинки", material("sole", "резинки"), "Резина|fixed"},
		{"橡胶底", material("sole", "橡胶底"), "Резина|fixed"},
		{"замша", material("upper", "замша"), "Замша|fixed"},
		{"замш", material("upper", "замш"), "Замша|fixed"},
		{"нат.замша", material("upper", "нат.замша"), "Замша|fixed"},
		{"нат. замша", material("upper", "нат. замша"), "Замша|fixed"},
		{"нат замша", material("upper", "нат замша"), "Замша|fixed"},
		{"натуральная замша", material("upper", "Натуральная замша"), "Замша|fixed"},
		{"замша в подкладке", material("lining", "замша"), "|pending"},
		{"нубук", material("upper", "нубук"), "Нубук|fixed"},
		{"нат.нубук", material("upper", "нат.нубук"), "Нубук|fixed"},
		{"велюр", material("upper", "велюр"), "Велюр|fixed"},
		{"нат.мех", material("lining", "нат.мех"), "Мех|fixed"},
		{"нат мех", material("lining", "нат мех"), "Мех|fixed"},
		{"на.мех", material("lining", "на.мех"), "Мех|fixed"},
		{"иск.мех", material("lining", "иск.мех"), "Мех|fixed"},
		{"искусственный мех", material("lining", "искусственный мех"), "Мех|fixed"},
		{"мех", material("lining", "мех"), "Мех|fixed"},
		{"真毛", material("lining", "真毛"), "Мех|fixed"},
		{"人造毛", material("lining", "人造毛"), "Мех|fixed"},
		{"мех в верхе", material("upper", "мех"), "|pending"},
		{"экокожа", material("upper", "экокожа"), "Искусственная кожа|fixed"},
		{"эко кожа", material("lining", "эко кожа"), "Искусственная кожа|fixed"},
		{"эко-кожа", material("upper", "эко-кожа"), "Искусственная кожа|fixed"},
		{"кожа иск.", material("upper", "кожа иск."), "Искусственная кожа|fixed"},
		{"иск кожа", material("upper", "иск кожа"), "Искусственная кожа|fixed"},
		{"текстильный", material("upper", "текстильный"), "Текстиль|fixed"},
		{"ткань", material("lining", "ткань"), "Текстиль|fixed"},
		// Каблук — не материал подошвы; части, сводящиеся к одному значению, — это значение.
		{"резина+каблук", material("sole", "резина+каблук"), "Резина|fixed"},
		{"ТЭП+каблук", material("sole", "ТЭП+каблук"), "Термопластичный эластомер|fixed"},
		{"tpr/тэп", material("sole", "tpr/тэп"), "Термопластичный эластомер|fixed"},
		{"резина/rubber", material("sole", "резина/rubber"), "Резина|fixed"},
		{"кожа/кожа — какая кожа", material("upper", "кожа/кожа"), "|ask|Кожа;Натуральная кожа"},
		{"Текстиль+PU — составной", material("upper", "Текстиль+PU"), "|ask|Комбинированный;Текстиль;Полиуретан"},
		{"кожа без уточнения", material("upper", "кожа"), "|ask|Кожа;Натуральная кожа"},
		{"ПУ в верхе", material("upper", "ПУ"), "|ask|Искусственная кожа;Полиуретан"},
		{"TPU в верхе", material("upper", "TPU"), "|pending"},
		{"ТПУ в верхе", material("upper", "ТПУ"), "|pending"},
		{"полимер в верхе", material("upper", "полимер"), "|pending"},
	})
	if cell := material("sole", "резина+каблук"); cell.Source != "резина+каблук" {
		t.Errorf("источник %q", cell.Source)
	}
}

func TestKindRules(t *testing.T) {
	runDict(t, []dictCase{
		// Значение столбца «Вид обуви».
		{"Туфли", kind("Туфли"), "Туфли|ok"},
		{"Сабо", kind("Сабо"), "Сабо|ok"},
		{"Мокасины", kind("Мокасины"), "Мокасины|ok"},
		{"боспножки", kind("Боспножки женские"), "Босоножки|fixed"},
		{"ботинги", kind("ботинги мужские"), "Ботинки|fixed"},
		{"уги", kind("Уги женские"), "Угги|fixed"},
		{"туфль", kind("Туфль женские"), "Туфли|fixed"},
		{"сапо не угадываем", kind("Сапо женские"), "|pending"},
		{"Обувь домашняя женская", kind("Обувь домашняя женская"), "Домашняя обувь|fixed"},
		{"Обувь домашняя мужская", kind("Обувь домашняя мужская"), "Домашняя обувь|fixed"},
		{"цвет вместо наименования", kind("черный"), "|pending"},
		{"размеры вместо наименования", kind("32-37"), "|pending"},
		{"число вместо наименования", kind("1"), "|pending"},
		// Решения владельца продукта: остаются вопросом.
		{"Полуботинки(кроссовки)", kind("Полуботинки(кроссовки)"), "|ask|Полуботинки;Кроссовки"},
		{"Полусапоги(ботильоны)", kind("Полусапоги(ботильоны)"), "|ask|Полусапоги;Ботильоны"},
		{"Туфли(балетки)", kind("Туфли(балетки)"), "|ask|Туфли;Балетки"},
	})
}

func TestGenderAndSeasonRules(t *testing.T) {
	cases := []struct {
		source        string
		column        bool
		gender, child string
	}{
		{"Кроссовки для мужчин", false, "Мужской|fixed", "Нет|fixed"},
		{"Туфли для женщин", false, "Женский|fixed", "Нет|fixed"},
		{"мужкие", true, "Мужской|fixed", "Нет|fixed"},
		{"Ботинки женкие", false, "Женский|fixed", "Нет|fixed"},
		{"Детская девочка", true, "|ask|Детский", "Да|fixed"},
	}
	var dict []dictCase
	for _, tc := range cases {
		gender, child := genderCells(tc.source, tc.column)
		dict = append(dict, dictCase{tc.source + "/gender", gender, tc.gender}, dictCase{tc.source + "/child", child, tc.child})
	}
	dict = append(dict,
		dictCase{"Деми", usage("Деми", "Нет"), "Весенне-осенняя обувь|fixed"},
		dictCase{"демисезон", usage("демисезон", "Нет"), "Весенне-осенняя обувь|fixed"},
		dictCase{"Лето", usage("Лето", "Нет"), "Летняя обувь|fixed"},
		dictCase{"Зима", usage("Зима", "Нет"), "Зимняя обувь|fixed"},
		dictCase{"Всесезон", usage("Всесезон", "Нет"), "Круглосезонная обувь|fixed"},
		dictCase{"круглогодичная", usage("круглогодичная", "Нет"), "Круглосезонная обувь|fixed"},
	)
	runDict(t, dict)
}
