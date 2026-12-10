package marking

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Тесты меняют пакетные списки (current): каждый возвращает встроенные через t.Cleanup и не идёт параллельно.

// optionsService — сервис поверх настроек в памяти; списки после теста — встроенные.
func optionsService(t *testing.T, settings map[string]string) (*Service, *memoryRepository) {
	t.Helper()
	t.Cleanup(func() { setOptions(nil, nil) })
	if settings == nil {
		settings = map[string]string{}
	}
	repo := &memoryRepository{settings: settings}
	return NewService(repo, nil, nil, nil), repo
}

// fieldByKey — поле из Fields().
func fieldByKey(t *testing.T, key string) Field {
	t.Helper()
	for _, field := range Fields() {
		if field.Key == key {
			return field
		}
	}
	t.Fatalf("поля %s нет в Fields()", key)
	return Field{}
}

func TestAddOption(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	builtin := len(lists["brand"].Options)

	field, value, err := s.AddOption(ctx, "brand", "  Лунный камень  ", 7)
	if err != nil || value != "Лунный камень" {
		t.Fatalf("AddOption: %q %v", value, err)
	}
	if field.Key != "brand" || field.Title != "Торговая марка" || len(field.Options) != builtin+1 ||
		field.Options[builtin] != "Лунный камень" || !slices.Equal(field.Added, []string{"Лунный камень"}) {
		t.Errorf("поле %+v", field)
	}
	if got := Options("brand"); len(got) != builtin+1 || got[builtin] != "Лунный камень" {
		t.Errorf("Options: последнее %q, всего %d", got[len(got)-1], len(got))
	}
	listed := fieldByKey(t, "brand")
	if !slices.Contains(listed.Options, "Лунный камень") || !slices.Equal(listed.Added, []string{"Лунный камень"}) {
		t.Errorf("Fields(): %v / %v", listed.Options[len(listed.Options)-1], listed.Added)
	}
	if other := fieldByKey(t, "color"); other.Added != nil {
		t.Errorf("у цвета добавленные %v", other.Added)
	}
	if got := repo.settings["marking.options"]; got != `{"brand":["Лунный камень"]}` {
		t.Errorf("настройка %s", got)
	}

	// Второе значение — в конец, первое остаётся.
	if _, _, err := s.AddOption(ctx, "brand", "Опал", 7); err != nil {
		t.Fatal(err)
	}
	if got := repo.settings["marking.options"]; got != `{"brand":["Лунный камень","Опал"]}` {
		t.Errorf("настройка после второго %s", got)
	}
}

// Дубль по NormKey (регистр, ё/е, пробелы) — встроенного или добавленного: настройка не пишется, в ответе — написание
// из списка.
func TestAddOptionDuplicate(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	if _, _, err := s.AddOption(ctx, "color", "Лунный камень", 1); err != nil {
		t.Fatal(err)
	}
	stored := repo.settings["marking.options"]
	for _, tc := range []struct{ field, value, want string }{
		{"brand", "bonavi", "BONAVI"},
		{"color", "  желтый ", "Жёлтый"},
		{"color", "ЗЕЛЕНЫЙ", "Зелёный"},
		{"upper", "натуральная   кожа", "Натуральная кожа"},
		{"color", "лунный   КАМЕНЬ", "Лунный камень"},
		{"color", " Лунный камень ", "Лунный камень"},
	} {
		field, value, err := s.AddOption(ctx, tc.field, tc.value, 1)
		if err != nil || value != tc.want {
			t.Errorf("%s %q: %q %v, ожидалось %q", tc.field, tc.value, value, err, tc.want)
		}
		if field.Key != tc.field || !slices.Contains(field.Options, tc.want) {
			t.Errorf("%s %q: поле %s", tc.field, tc.value, field.Key)
		}
	}
	if repo.settings["marking.options"] != stored {
		t.Errorf("настройка изменена: %s", repo.settings["marking.options"])
	}
	if added := fieldByKey(t, "color").Added; !slices.Equal(added, []string{"Лунный камень"}) {
		t.Errorf("добавленные цвета %v", added)
	}
	if fieldByKey(t, "brand").Added != nil || len(Options("brand")) != len(lists["brand"].Options) {
		t.Errorf("встроенный дубль добавлен в марки")
	}
}

func TestOptionValidation(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	for _, tc := range []struct {
		name, field, value string
		want               error
	}{
		{"поле без списка", "article", "А1", ErrOptionField},
		{"знак соответствия", "conformityMark", "Может быть", ErrOptionField},
		{"неизвестное поле", "nope", "А1", ErrOptionField},
		{"пустое поле", "", "А1", ErrOptionField},
		{"поле правила", "kpved", "15.20.13", ErrOptionField},
		{"пустое значение", "brand", "", ErrOptionValue},
		{"из пробелов", "brand", " \t ", ErrOptionValue},
		{"101 символ", "brand", strings.Repeat("я", 101), ErrOptionValue},
		{"101 символ и пробелы по краям", "brand", " " + strings.Repeat("я", 101) + " ", ErrOptionValue},
		{"нулевой символ", "brand", "Лун\u0000ный", ErrOptionValue},
		{"символ нулевой ширины", "brand", "Лун\u200bный", ErrOptionValue},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := s.AddOption(ctx, tc.field, tc.value, 1); !errors.Is(err, tc.want) {
				t.Errorf("AddOption: %v, ожидалось %v", err, tc.want)
			}
			if _, err := s.RenameOption(ctx, tc.field, tc.value, "Новое", 1); !errors.Is(err, tc.want) {
				t.Errorf("RenameOption: %v, ожидалось %v", err, tc.want)
			}
			if _, err := s.DeleteOption(ctx, tc.field, tc.value, 1); !errors.Is(err, tc.want) {
				t.Errorf("DeleteOption: %v, ожидалось %v", err, tc.want)
			}
		})
	}
	if len(repo.settings) != 0 {
		t.Errorf("настройки изменены: %v", repo.settings)
	}
	// Ровно 100 символов кириллицей — можно (не байты: в UTF-8 это 200 байт); пробелы по краям не считаются.
	hundred := strings.Repeat("я", 100)
	if _, value, err := s.AddOption(ctx, "brand", "  "+hundred+"  ", 1); err != nil || value != hundred {
		t.Errorf("100 символов: %v", err)
	}
	// Новое имя проверяется так же.
	for _, to := range []string{"", "   ", strings.Repeat("я", 101)} {
		if _, err := s.RenameOption(ctx, "brand", hundred, to, 1); !errors.Is(err, ErrOptionValue) {
			t.Errorf("переименование в %q: %v", to, err)
		}
	}
	// Переводы строк, табы и повторные пробелы внутри — один пробел.
	if _, value, err := s.AddOption(ctx, "brand", "Лунный\n\tкамень  синий", 1); err != nil || value != "Лунный камень синий" {
		t.Errorf("пробелы внутри: %q %v", value, err)
	}
	// Любое поле со встроенным списком, не только из fieldOrder.
	if _, value, err := s.AddOption(ctx, "circulationMark", "Может быть", 1); err != nil || value != "Может быть" {
		t.Errorf("знак обращения: %q %v", value, err)
	}
}

// 501-е добавленное значение поля — отказ, настройка не меняется; дубль на потолке — по-прежнему написание из списка.
func TestAddOptionLimit(t *testing.T) {
	ctx := context.Background()
	values := make([]string, maxAddedOptions)
	for i := range values {
		values[i] = "Марка " + strconv.Itoa(i)
	}
	encoded, err := json.Marshal(map[string][]string{"brand": values})
	if err != nil {
		t.Fatal(err)
	}
	s, repo := optionsService(t, map[string]string{"marking.options": string(encoded)})
	if _, _, err := s.AddOption(ctx, "brand", "Лунный камень", 1); !errors.Is(err, ErrOptionLimit) {
		t.Errorf("501-е: %v", err)
	}
	if repo.settings["marking.options"] != string(encoded) {
		t.Error("настройка изменена отказом")
	}
	if _, value, err := s.AddOption(ctx, "brand", "марка 7", 1); err != nil || value != "Марка 7" {
		t.Errorf("дубль на потолке: %q %v", value, err)
	}
}

// Добавленное, совпавшее со встроенным (options.json обновили) или с более ранним добавленным, в списках один раз и
// не в Added.
func TestSetAddedSkipsDuplicates(t *testing.T) {
	t.Cleanup(func() { setOptions(nil, nil) })
	setOptions(map[string][]string{"brand": {"bonavi", "Опал", "ОПАЛ"}}, nil)
	count := 0
	for _, option := range Options("brand") {
		if NormKey(option) == "bonavi" {
			count++
		}
	}
	if count != 1 || len(Options("brand")) != len(lists["brand"].Options)+1 {
		t.Errorf("BONAVI %d раз, всего %d", count, len(Options("brand")))
	}
	if added := fieldByKey(t, "brand").Added; !slices.Equal(added, []string{"Опал"}) {
		t.Errorf("добавленные %v", added)
	}
}

func TestRenameOption(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	for _, value := range []string{"Лунный камень", "Опал"} {
		if _, _, err := s.AddOption(ctx, "color", value, 1); err != nil {
			t.Fatal(err)
		}
	}
	stored := repo.settings["marking.options"]
	for _, tc := range []struct {
		name, value, to string
		want            error
	}{
		{"встроенное", "Белый", "Белоснежный", ErrOptionBuiltin},
		{"неизвестное", "Нет такого", "Другое", ErrOptionNotFound},
		{"встроенное в другом регистре — не найдено", "белый", "Белоснежный", ErrOptionNotFound},
		{"в имя встроенного", "Лунный камень", "белый", ErrOptionExists},
		{"в имя встроенного через ё/е", "Лунный камень", "желтый", ErrOptionExists},
		{"в имя добавленного", "Лунный камень", "  ОПАЛ ", ErrOptionExists},
	} {
		if _, err := s.RenameOption(ctx, "color", tc.value, tc.to, 1); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ожидалось %v", tc.name, err, tc.want)
		}
	}
	if repo.settings["marking.options"] != stored {
		t.Errorf("настройка изменена отказом: %s", repo.settings["marking.options"])
	}

	field, err := s.RenameOption(ctx, "color", "Лунный камень", " Звёздная пыль ", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(field.Added, []string{"Звёздная пыль", "Опал"}) || slices.Contains(Options("color"), "Лунный камень") ||
		!slices.Contains(Options("color"), "Звёздная пыль") {
		t.Errorf("после переименования: %v / %v", field.Added, Options("color")[len(Options("color"))-2:])
	}
	if got := repo.settings["marking.options"]; got != `{"color":["Звёздная пыль","Опал"]}` {
		t.Errorf("настройка %s", got)
	}

	// Только регистр того же значения — можно.
	if field, err = s.RenameOption(ctx, "color", "Опал", "ОПАЛ", 1); err != nil || !slices.Equal(field.Added, []string{"Звёздная пыль", "ОПАЛ"}) {
		t.Errorf("смена регистра: %v %v", err, field.Added)
	}
	// В то же имя — без ошибки, ничего не меняется.
	if field, err = s.RenameOption(ctx, "color", "ОПАЛ", "ОПАЛ", 1); err != nil || !slices.Equal(field.Added, []string{"Звёздная пыль", "ОПАЛ"}) {
		t.Errorf("в то же имя: %v %v", err, field.Added)
	}
	if got := repo.settings["marking.options"]; got != `{"color":["Звёздная пыль","ОПАЛ"]}` {
		t.Errorf("настройка %s", got)
	}
}

// Материал верха и вид обуви из правила: переименование меняет значение и в сохранённом правиле.
func TestRenameOptionInRules(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct{ field, value, to string }{
		{"upper", "Кожа страуса", "Страусиная кожа"},
		{"kind", "Сабо-мюли", "Мюли-сабо"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			s, repo := optionsService(t, nil)
			if _, _, err := s.AddOption(ctx, tc.field, tc.value, 1); err != nil {
				t.Fatal(err)
			}
			rules := defaultRules()
			list := ruleList(&rules.Groups[0], tc.field)
			*list = append(*list, tc.value)
			if _, err := s.SaveRules(ctx, rules, 1); err != nil {
				t.Fatal(err)
			}
			if _, err := s.RenameOption(ctx, tc.field, tc.value, tc.to, 1); err != nil {
				t.Fatal(err)
			}
			saved, err := s.Rules(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if got := *ruleList(&saved.Groups[0], tc.field); !slices.Contains(got, tc.to) || slices.Contains(got, tc.value) {
				t.Errorf("группа 1 правила: %v", got)
			}
			if strings.Contains(repo.settings["marking.rules"], tc.value) {
				t.Errorf("старое имя осталось в правиле: %s", repo.settings["marking.rules"])
			}
			// Остальное правило не тронуто.
			want := defaultRules()
			if len(saved.Groups) != len(want.Groups) || saved.Groups[1].KPVED != want.Groups[1].KPVED || saved.Adult != want.Adult {
				t.Errorf("правило изменено сверх переименования: %+v", saved.Groups[1])
			}
		})
	}

	// Значения нет в правиле — правило не записывается.
	s, repo := optionsService(t, nil)
	if _, _, err := s.AddOption(ctx, "upper", "Кожа страуса", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RenameOption(ctx, "upper", "Кожа страуса", "Страусиная кожа", 1); err != nil {
		t.Fatal(err)
	}
	if _, ok := repo.settings["marking.rules"]; ok {
		t.Errorf("правило записано: %s", repo.settings["marking.rules"])
	}
}

func TestDeleteOption(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	for _, value := range []string{"Лунный камень", "Опал"} {
		if _, _, err := s.AddOption(ctx, "color", value, 1); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name, value string
		want        error
	}{
		{"неизвестное", "Нет такого", ErrOptionNotFound},
		{"встроенное в другом регистре — не найдено", "белый", ErrOptionNotFound},
	} {
		if _, err := s.DeleteOption(ctx, "color", tc.value, 1); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ожидалось %v", tc.name, err, tc.want)
		}
	}
	if !slices.Contains(Options("color"), "Белый") {
		t.Error("встроенное удалено")
	}
	if _, ok := repo.settings["marking.options.removed"]; ok {
		t.Errorf("скрытые записаны отказом: %s", repo.settings["marking.options.removed"])
	}

	field, err := s.DeleteOption(ctx, "color", " Лунный камень ", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(field.Added, []string{"Опал"}) || slices.Contains(field.Options, "Лунный камень") || slices.Contains(Options("color"), "Лунный камень") {
		t.Errorf("после удаления: %v", field.Added)
	}
	if got := repo.settings["marking.options"]; got != `{"color":["Опал"]}` {
		t.Errorf("настройка %s", got)
	}
	// Последнее добавленное: Added пусто, список — встроенный, ключ поля из настройки убран.
	if field, err = s.DeleteOption(ctx, "color", "Опал", 1); err != nil || field.Added != nil || !slices.Equal(field.Options, lists["color"].Options) {
		t.Errorf("последнее: %v %v", err, field.Added)
	}
	if got := repo.settings["marking.options"]; got != `{}` {
		t.Errorf("настройка %s", got)
	}
}

// Материал верха и вид обуви из правила не удаляются.
func TestDeleteOptionInRules(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct{ field, value string }{{"upper", "Кожа страуса"}, {"kind", "Сабо-мюли"}} {
		t.Run(tc.field, func(t *testing.T) {
			s, repo := optionsService(t, nil)
			if _, _, err := s.AddOption(ctx, tc.field, tc.value, 1); err != nil {
				t.Fatal(err)
			}
			rules := defaultRules()
			list := ruleList(&rules.Groups[2], tc.field)
			*list = append(*list, tc.value)
			if _, err := s.SaveRules(ctx, rules, 1); err != nil {
				t.Fatal(err)
			}
			stored := repo.settings["marking.options"]
			if _, err := s.DeleteOption(ctx, tc.field, tc.value, 1); !errors.Is(err, ErrOptionInRule) {
				t.Errorf("удаление из правила: %v", err)
			}
			if !slices.Contains(Options(tc.field), tc.value) || repo.settings["marking.options"] != stored {
				t.Errorf("значение удалено: %s", repo.settings["marking.options"])
			}
			// Убрали из правила — удаляется.
			if _, err := s.SaveRules(ctx, defaultRules(), 1); err != nil {
				t.Fatal(err)
			}
			if _, err := s.DeleteOption(ctx, tc.field, tc.value, 1); err != nil || slices.Contains(Options(tc.field), tc.value) {
				t.Errorf("после правила: %v", err)
			}
		})
	}
}

func TestLoadOptions(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	if _, _, err := s.AddOption(ctx, "brand", "Лунный камень", 1); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddOption(ctx, "upper", "Кожа страуса", 1); err != nil {
		t.Fatal(err)
	}
	setOptions(nil, nil)
	if slices.Contains(Options("brand"), "Лунный камень") {
		t.Fatal("setOptions(nil, nil) не сбросил списки")
	}
	s.LoadOptions(ctx)
	if !slices.Contains(Options("brand"), "Лунный камень") || !slices.Equal(fieldByKey(t, "upper").Added, []string{"Кожа страуса"}) {
		t.Errorf("после LoadOptions: %v", fieldByKey(t, "brand").Added)
	}

	// Битая настройка, неизвестное поле в ней или сбой базы — встроенные списки, без паники.
	brokenRepos := map[string]*memoryRepository{
		"битый JSON":  {settings: map[string]string{"marking.options": `{"brand":["Лунный`}},
		"не тот тип":  {settings: map[string]string{"marking.options": `{"brand":"Лунный камень"}`}},
		"сбой базы":   {err: errors.New("db down")},
		"не задано":   {settings: map[string]string{}},
		"чужое поле":  {settings: map[string]string{"marking.options": `{"article":["А1"]}`}},
		"пустой JSON": {settings: map[string]string{"marking.options": `{}`}},
		"битые скрытые": {settings: map[string]string{"marking.options": `{"brand":["Лунный камень"]}`,
			"marking.options.removed": `{"brand":`}},
		"скрытые не того типа": {settings: map[string]string{"marking.options.removed": `{"brand":"Uilliarry"}`}},
	}
	for name, broken := range brokenRepos {
		repo.settings = map[string]string{"marking.options": `{"brand":["Лунный камень"]}`}
		s.LoadOptions(ctx)
		NewService(broken, nil, nil, nil).LoadOptions(ctx)
		for key, list := range lists {
			if !slices.Equal(Options(key), list.Options) {
				t.Errorf("%s: список %s не встроенный (%d из %d)", name, key, len(Options(key)), len(list.Options))
			}
		}
		if added := fieldByKey(t, "brand").Added; added != nil {
			t.Errorf("%s: добавленные %v", name, added)
		}
	}
	if Options("article") != nil {
		t.Errorf("у артикула появился список")
	}
}

// Значение, добавленное в список, проверка программой принимает; удалили — снова «нет в списке сайта».
func TestProgramRemarksAddedOption(t *testing.T) {
	ctx := context.Background()
	s, _ := optionsService(t, nil)
	rows := []Row{shoeRow(2, map[string]Cell{"brand": okCell("", "Foo Bar")})}
	const notListed = "[2]|brand|Марки «Foo Bar» нет в списке сайта — выберите марку из списка или сначала заведите её на сайте||false"
	if got := remarkText(programRemarks(rows)); got != notListed {
		t.Fatalf("до добавления: %s", got)
	}
	if _, _, err := s.AddOption(ctx, "brand", "Foo Bar", 1); err != nil {
		t.Fatal(err)
	}
	if got := remarkText(programRemarks(rows)); got != "" {
		t.Errorf("после добавления: %s", got)
	}
	if _, err := s.DeleteOption(ctx, "brand", "Foo Bar", 1); err != nil {
		t.Fatal(err)
	}
	if got := remarkText(programRemarks(rows)); got != notListed {
		t.Errorf("после удаления: %s", got)
	}
}

// «Наименование» — список сайта из 27 значений (options.json) в Fields(); поле не из fixedFields: своё значение
// добавляется. Проверка программой: пустое наименование — без замечания (поле необязательное), не из списка — «нет в
// списке» (в другом регистре — с предложением), добавленное значение принимается.
func TestNameOptions(t *testing.T) {
	ctx := context.Background()
	s, _ := optionsService(t, nil)
	want := []string{"Сапоги", "Полусапоги", "Ботинки", "Полуботинки", "Туфли", "Туфли-лодочки", "Мокасины", "Сандалии", "Сандалеты",
		"Кроссовки", "Полуботинки (Лоферы)", "Полуботинки(Слипоны)", "Полуботинки(Кроссовки)", "Полуботинки(Кеды)", "Туфли (Балетки)",
		"Туфли (Танкетки)", "Туфли (Мокасы)", "Туфли домашние (тапочки)", "Туфли летние открытые (Сабо)", "Туфли летние открытые (Мюли)",
		"Туфли летние открытые (Босоножки)", "Пантолеты (Сланцы)", "Пантолеты (шлепанцы)", "Полусапоги(Дутыши)", "Полусапоги(Угги)",
		"Полусапоги(Ботильоны)", "Полусапоги(Дутики)"}
	field := fieldByKey(t, "name")
	if field.Title != "Наименование" || !slices.Equal(field.Options, want) || !slices.Equal(Options("name"), want) {
		t.Errorf("поле %q: %d значений %v", field.Title, len(field.Options), field.Options)
	}

	remarks := func(name string) string {
		return remarkText(programRemarks([]Row{shoeRow(2, map[string]Cell{"name": okCell("", name)})}))
	}
	for _, tc := range []struct{ name, want string }{
		{"", ""},
		{"   ", ""},
		{"Полуботинки(Кеды)", ""},
		{"Мюли", "[2]|name|Значения «Мюли» нет в списке сайта — выберите значение из списка||false"},
		{"ботинки", "[2]|name|Значения «ботинки» нет в списке сайта — выберите значение из списка|Ботинки|false"},
	} {
		if got := remarks(tc.name); got != tc.want {
			t.Errorf("наименование %q: %q, ожидалось %q", tc.name, got, tc.want)
		}
	}
	if _, _, err := s.AddOption(ctx, "name", "Мюли", 1); err != nil {
		t.Fatalf("добавить наименование: %v", err)
	}
	if got := remarks("Мюли"); got != "" {
		t.Errorf("добавленное наименование: %s", got)
	}
}

// Встроенные списки не портятся: ни добавлением, ни правкой среза, полученного из Options и setOptions.
func TestBuiltinOptionsIntact(t *testing.T) {
	ctx := context.Background()
	s, _ := optionsService(t, nil)
	before := slices.Clone(lists["brand"].Options)
	if _, _, err := s.AddOption(ctx, "brand", "Лунный камень", 1); err != nil {
		t.Fatal(err)
	}
	setOptions(nil, nil)
	if !slices.Equal(Options("brand"), before) || !slices.Equal(lists["brand"].Options, before) {
		t.Fatalf("встроенный список изменён: %d из %d", len(Options("brand")), len(before))
	}
	// Действующий список — свой массив: правка его элемента не доходит до встроенного (options.json).
	Options("brand")[0] = "Подмена"
	if lists["brand"].Options[0] != before[0] {
		t.Fatalf("действующий список делит массив со встроенным")
	}
	setOptions(nil, nil)
	// append к действующему списку не пишет в массив следующего.
	_ = append(Options("brand"), "Протечка")
	setOptions(map[string][]string{"brand": {"Опал"}}, nil)
	if got := Options("brand"); got[len(got)-1] != "Опал" || len(got) != len(before)+1 {
		t.Errorf("после append: последнее %q", got[len(got)-1])
	}
	// Карта, переданная в setOptions, потом меняется — списки нет.
	added := map[string][]string{"brand": {"Опал"}}
	setOptions(added, nil)
	added["brand"][0] = "Подмена"
	if got := Options("brand"); got[len(got)-1] != "Опал" || !slices.Equal(fieldByKey(t, "brand").Added, []string{"Опал"}) {
		t.Errorf("подмена через карту: %q", got[len(got)-1])
	}
	// Поле из Fields() правится — действующий список нет.
	fieldByKey(t, "brand").Options[0] = "Подмена"
	if Options("brand")[0] != before[0] {
		t.Errorf("Fields() отдаёт общий срез")
	}
	setOptions(nil, nil)
	if !slices.Equal(Options("brand"), before) {
		t.Errorf("после сброса: %d из %d", len(Options("brand")), len(before))
	}
}

// Встроенное значение открытого поля удаляется скрытием: пропадает из Options, Fields и проверки программой,
// options.json не меняется; добавили то же название — вернулось встроенным.
func TestDeleteBuiltinOption(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	before := slices.Clone(lists["brand"].Options)
	if !slices.Contains(before, "Uilliarry") {
		t.Fatal("в options.json нет марки Uilliarry")
	}
	rows := []Row{shoeRow(2, map[string]Cell{"brand": okCell("", "Uilliarry")})}
	const notListed = "[2]|brand|Марки «Uilliarry» нет в списке сайта — выберите марку из списка или сначала заведите её на сайте||false"
	if got := remarkText(programRemarks(rows)); got != "" {
		t.Fatalf("до удаления: %s", got)
	}

	field, err := s.DeleteOption(ctx, "brand", " Uilliarry ", 3)
	if err != nil {
		t.Fatal(err)
	}
	if field.Added != nil || field.Fixed || len(field.Options) != len(before)-1 || slices.Contains(field.Options, "Uilliarry") {
		t.Errorf("поле после удаления: %d значений, added %v", len(field.Options), field.Added)
	}
	if slices.Contains(Options("brand"), "Uilliarry") || slices.Contains(fieldByKey(t, "brand").Options, "Uilliarry") {
		t.Error("марка осталась в действующем списке")
	}
	if got := repo.settings["marking.options.removed"]; got != `{"brand":["Uilliarry"]}` {
		t.Errorf("скрытые %s", got)
	}
	if _, ok := repo.settings["marking.options"]; ok {
		t.Errorf("добавленные записаны: %s", repo.settings["marking.options"])
	}
	if got := remarkText(programRemarks(rows)); got != notListed {
		t.Errorf("проверка после удаления: %s", got)
	}
	if !slices.Equal(lists["brand"].Options, before) {
		t.Error("встроенный список изменён удалением")
	}

	// Уже скрытое — не найдено; переименовать встроенное по-прежнему нельзя.
	if _, err := s.DeleteOption(ctx, "brand", "Uilliarry", 3); !errors.Is(err, ErrOptionNotFound) {
		t.Errorf("повторное удаление: %v", err)
	}
	if _, err := s.RenameOption(ctx, "brand", "BONAVI", "Бонави", 3); !errors.Is(err, ErrOptionBuiltin) {
		t.Errorf("переименование встроенного: %v", err)
	}

	// Сброс памяти и LoadOptions — скрытое снова скрыто.
	setOptions(nil, nil)
	if !slices.Equal(Options("brand"), before) || !slices.Equal(lists["brand"].Options, before) {
		t.Fatal("сброс не вернул встроенный список")
	}
	s.LoadOptions(ctx)
	if slices.Contains(Options("brand"), "Uilliarry") || len(Options("brand")) != len(before)-1 {
		t.Errorf("после LoadOptions: %d значений", len(Options("brand")))
	}

	// Добавили то же название в другом регистре — вернулось встроенное написание на своё место, в Added его нет.
	field, value, err := s.AddOption(ctx, "brand", "uilliARRY", 3)
	if err != nil || value != "Uilliarry" {
		t.Fatalf("возврат: %q %v", value, err)
	}
	if field.Added != nil || !slices.Equal(field.Options, before) || !slices.Equal(Options("brand"), before) {
		t.Errorf("после возврата: added %v, %d значений", field.Added, len(field.Options))
	}
	if got := repo.settings["marking.options.removed"]; got != `{}` {
		t.Errorf("скрытые после возврата %s", got)
	}
	if _, ok := repo.settings["marking.options"]; ok {
		t.Errorf("возврат записан в добавленные: %s", repo.settings["marking.options"])
	}
	if got := remarkText(programRemarks(rows)); got != "" {
		t.Errorf("проверка после возврата: %s", got)
	}
}

// Закрытые поля: встроенные значения не удаляются, добавленные — удаляются; Fixed в Fields() только у них.
func TestDeleteBuiltinFixedFields(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	for _, key := range []string{"child", "gender", "circulationMark"} {
		for _, value := range lists[key].Options {
			if _, err := s.DeleteOption(ctx, key, value, 1); !errors.Is(err, ErrOptionBuiltin) {
				t.Errorf("%s %q: %v", key, value, err)
			}
		}
		if _, _, err := s.AddOption(ctx, key, "Может быть", 1); err != nil {
			t.Fatal(err)
		}
		field, err := s.DeleteOption(ctx, key, "Может быть", 1)
		if err != nil || field.Added != nil || !field.Fixed || !slices.Equal(field.Options, lists[key].Options) {
			t.Errorf("%s: добавленное не удалено: %v %+v", key, err, field)
		}
	}
	if _, ok := repo.settings["marking.options.removed"]; ok {
		t.Errorf("скрытые записаны: %s", repo.settings["marking.options.removed"])
	}
	for _, field := range Fields() {
		if want := field.Key == "child" || field.Key == "gender" || field.Key == "circulationMark"; field.Fixed != want {
			t.Errorf("%s: Fixed %v", field.Key, field.Fixed)
		}
	}
}

// Встроенные материал верха и вид обуви из правила по умолчанию (несохранённого) не скрываются.
func TestDeleteBuiltinInRules(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	rules := defaultRules()
	for field, value := range map[string]string{"upper": rules.Groups[0].Upper[0], "kind": rules.Groups[0].Kinds[0]} {
		if !slices.Contains(lists[field].Options, value) {
			t.Fatalf("%s %q не из options.json", field, value)
		}
		if _, err := s.DeleteOption(ctx, field, value, 1); !errors.Is(err, ErrOptionInRule) {
			t.Errorf("%s %q: %v", field, value, err)
		}
		if !slices.Contains(Options(field), value) {
			t.Errorf("%s %q скрыто", field, value)
		}
	}
	if len(repo.settings) != 0 {
		t.Errorf("настройки изменены: %v", repo.settings)
	}
}

// Последнее значение списка не удаляется — ни скрытием встроенного, ни удалением добавленного.
func TestDeleteLastOption(t *testing.T) {
	ctx := context.Background()
	colors := lists["color"].Options
	encoded, err := json.Marshal(map[string][]string{"color": colors[1:]})
	if err != nil {
		t.Fatal(err)
	}
	s, repo := optionsService(t, map[string]string{"marking.options.removed": string(encoded)})
	s.LoadOptions(ctx)
	if got := Options("color"); !slices.Equal(got, colors[:1]) {
		t.Fatalf("цвета после скрытия: %v", got)
	}
	if _, err := s.DeleteOption(ctx, "color", colors[0], 1); !errors.Is(err, ErrOptionLast) {
		t.Errorf("последнее встроенное: %v", err)
	}
	if repo.settings["marking.options.removed"] != string(encoded) {
		t.Error("скрытые изменены отказом")
	}
	// Добавили своё — встроенное скрывается, а своё последнее — нет.
	if _, _, err := s.AddOption(ctx, "color", "Лунный камень", 1); err != nil {
		t.Fatal(err)
	}
	if field, err := s.DeleteOption(ctx, "color", colors[0], 1); err != nil || !slices.Equal(field.Options, []string{"Лунный камень"}) {
		t.Fatalf("скрытие при добавленном: %v %v", err, field.Options)
	}
	if _, err := s.DeleteOption(ctx, "color", "Лунный камень", 1); !errors.Is(err, ErrOptionLast) {
		t.Errorf("последнее добавленное: %v", err)
	}
	if repo.settings["marking.options"] != `{"color":["Лунный камень"]}` || !slices.Equal(Options("color"), []string{"Лунный камень"}) {
		t.Errorf("добавленное удалено отказом: %s", repo.settings["marking.options"])
	}
}

// Добавленное можно переименовать в название скрытого встроенного: оно в списке как добавленное.
func TestRenameOptionIntoHiddenBuiltin(t *testing.T) {
	ctx := context.Background()
	s, repo := optionsService(t, nil)
	if _, err := s.DeleteOption(ctx, "brand", "Uilliarry", 1); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddOption(ctx, "brand", "Лунный камень", 1); err != nil {
		t.Fatal(err)
	}
	field, err := s.RenameOption(ctx, "brand", "Лунный камень", "uilliarry", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(field.Added, []string{"uilliarry"}) || !slices.Contains(Options("brand"), "uilliarry") || slices.Contains(Options("brand"), "Uilliarry") {
		t.Errorf("после переименования: %v", field.Added)
	}
	if repo.settings["marking.options"] != `{"brand":["uilliarry"]}` || repo.settings["marking.options.removed"] != `{"brand":["Uilliarry"]}` {
		t.Errorf("настройки %v", repo.settings)
	}
}
