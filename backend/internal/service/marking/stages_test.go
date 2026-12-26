package marking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Код коробки у кода: коды по порядку, в коробку — «Пар в коробке»; без него — поровну на «Коробок» (вверх); лишние —
// в последнюю коробку; нет номера строки или коробок — пусто.
func TestCodesLinesBoxes(t *testing.T) {
	codes := []string{"a", "b", "c", "d", "e"}
	boxesOf := func(boxNo int64, boxes, perBox string) []string {
		row := Row{BoxNo: boxNo, Cells: map[string]Cell{"boxes": okCell(boxes, boxes), "pairsPerBox": okCell(perBox, perBox)}}
		var got []string
		for _, line := range codesLines(row, codes) {
			got = append(got, line[0])
		}
		return got
	}
	for _, c := range []struct {
		boxNo         int64
		boxes, perBox string
		want          []string
	}{
		{15271, "3", "2", []string{"15271-003-001", "15271-003-001", "15271-003-002", "15271-003-002", "15271-003-003"}},
		{15271, "2", "", []string{"15271-002-001", "15271-002-001", "15271-002-001", "15271-002-002", "15271-002-002"}},
		{15271, "2", "2", []string{"15271-002-001", "15271-002-001", "15271-002-002", "15271-002-002", "15271-002-002"}},
		{15271, "", "2", []string{"", "", "", "", ""}},
		{0, "2", "2", []string{"", "", "", "", ""}},
	} {
		if got := boxesOf(c.boxNo, c.boxes, c.perBox); !slices.Equal(got, c.want) {
			t.Errorf("%d, коробок %q, пар %q: %v, ждали %v", c.boxNo, c.boxes, c.perBox, got, c.want)
		}
	}
}

// Коды логиста в файле кодов: только его коды, но номер коробки — сквозной по всем кодам строки (коды 3–4 из 6 при 2
// в коробке — коробка -002, а не -001); его кодов нет или они не из этой строки — пусто.
func TestCargoLinesBoxes(t *testing.T) {
	row := Row{BoxNo: 15271, Cells: map[string]Cell{"article": okCell("A5", "A5"), "boxes": okCell("3", "3"), "pairsPerBox": okCell("2", "2")}}
	all := codesLines(row, []string{"c1", "c2", "c3", "c4", "c5", "c6"})
	for _, c := range []struct {
		name string
		own  []string
		want [][]string
	}{
		{"коды 3–4", []string{"c3", "c4"}, [][]string{{"15271-003-002", "A5", "c3"}, {"15271-003-002", "A5", "c4"}}},
		{"коды 2 и 6", []string{"c6", "c2"}, [][]string{{"15271-003-001", "A5", "c2"}, {"15271-003-003", "A5", "c6"}}},
		{"нет кодов", nil, [][]string{}},
		{"чужие коды", []string{"x1"}, [][]string{}},
	} {
		if got := cargoLines(slices.Clone(all), c.own); !slices.EqualFunc(got, c.want, slices.Equal) {
			t.Errorf("%s: %v, ждали %v", c.name, got, c.want)
		}
	}
}

// Код маркировки: 31 знак — «01», GTIN из 14 цифр с верной контрольной цифрой GS1, «21», 13 знаков серийного номера из
// алфавита; у одной строки GTIN общий, серийные номера разные.
func TestMarkingCode(t *testing.T) {
	for digits, want := range map[string]string{"0460123456789": "3", "0000000000000": "0", "1234567890123": "1"} {
		if got := gs1Check(digits); got != want {
			t.Errorf("контрольная цифра %s: %s, ждали %s", digits, got, want)
		}
	}
	gtin, err := markingGTIN()
	if err != nil {
		t.Fatal(err)
	}
	if len(gtin) != 14 || strings.Trim(gtin, "0123456789") != "" || gs1Check(gtin[:13]) != gtin[13:] {
		t.Fatalf("GTIN %q", gtin)
	}
	seen := map[string]bool{}
	for range 2000 {
		code, err := markingCode(gtin)
		if err != nil {
			t.Fatal(err)
		}
		serial := code[18:]
		if len(code) != 31 || code[:2] != "01" || code[2:16] != gtin || code[16:18] != "21" ||
			strings.Trim(serial, serialAlphabet) != "" || len(serial) != 13 {
			t.Fatalf("код %q", code)
		}
		if seen[code] {
			t.Fatalf("повтор %q", code)
		}
		seen[code] = true
	}
}

// Имя файла кодов — по артикулам строк: один — «артикул.xlsx», повторы один раз, больше трёх — «и ещё N»; без
// артикулов — запасное имя; недопустимые в имени файла символы и кавычки — «_».
func TestCodesFileName(t *testing.T) {
	row := func(article string) Row { return Row{Cells: map[string]Cell{"article": {Value: article}}} }
	cases := []struct {
		name string
		rows []Row
		want string
	}{
		{"один артикул", []Row{row(" 12F2-2-1105 ")}, "12F2-2-1105.xlsx"},
		{"без артикула", []Row{row("")}, "строка-5.xlsx"},
		{"повтор артикула (размеры)", []Row{row("A1"), row("A1"), row("B2")}, "A1, B2.xlsx"},
		{"больше трёх", []Row{row("A1"), row("B2"), row("C3"), row("D4"), row("E5")}, "A1, B2, C3 и ещё 2.xlsx"},
		{"недопустимые символы", []Row{row(`AB/12:"x".`)}, "AB_12__x_.xlsx"},
	}
	for _, c := range cases {
		if got := codesFileName(c.rows, "строка-5.xlsx"); got != c.want {
			t.Errorf("%s: codesFileName = %q, want %q", c.name, got, c.want)
		}
	}
}

// raceFiles — таблица в памяти: перед каждой из первых races записей заказ меняет другой сотрудник (other) — запись не
// проходит (ErrMarkingChanged), как условный UPDATE по updated_at.
type raceFiles struct {
	*kindFiles
	races int
	other func()
}

func (r *raceFiles) SaveMarkingTable(ctx context.Context, in *repository.MarkingFile, withRemarks, unsent bool) error {
	if !in.UpdatedAt.IsZero() && r.races > 0 {
		r.races--
		r.other()
		return repository.ErrMarkingChanged
	}
	return r.kindFiles.SaveMarkingTable(ctx, in, withRemarks, unsent)
}

// Правки двух сотрудников не затирают друг друга: пишутся только строки changed (новая — на своё место), удаляются только
// removed, чужая правка и чужое удаление остаются — и когда их сохранили во время самой записи. Заказ меняют три раза
// подряд — ConflictError. Скрытые от клиента ячейки остаются сохранёнными.
func TestSaveChangesMerge(t *testing.T) {
	color := func(value string) map[string]Cell { return map[string]Cell{"color": okCell(value, value)} }
	start := []Row{shoeRow(1, nil), shoeRow(2, nil), shoeRow(3, nil), shoeRow(4, nil)}
	start[0].Cells[nameField] = okCell("Ботинки", "Ботинки")
	table := func(rows []Row) string {
		var out []string
		for _, row := range rows {
			out = append(out, fmt.Sprintf("%d:%s", row.SourceRow, row.Cells["color"].Value))
		}
		return strings.Join(out, " ")
	}
	// Страница открыта на start: строка 1 изменена, 3 удалена, 9 добавлена после 2; строку 4 удалил другой, 2 — изменил.
	page := []Row{shoeRow(1, color("Белый")), shoeRow(2, nil), shoeRow(9, color("Синий")), shoeRow(4, nil)}
	edit := TableEdit{Changed: []int{1, 9}, Removed: []int{3}}
	for _, races := range []int{0, 1, 3} {
		_, kinds := kindService(t, start, nil, sonnet(nil), &fakeModel{name: "second"})
		other := func() {
			rows := []Row{shoeRow(1, nil), shoeRow(2, color("Красный")), shoeRow(3, nil)}
			rows[0].Cells[nameField] = okCell("Ботинки", "Ботинки")
			kinds.file.TableRows, _ = json.Marshal(rows)
		}
		if races == 0 {
			other()
		}
		kinds.file.UpdatedAt = time.Now()
		files := &raceFiles{kindFiles: kinds, races: races, other: other}
		svc := NewService(&memoryRepository{}, files, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
		got, _, err := svc.SaveChanges(t.Context(), 1, "Sheet1", page, edit, nil, true)
		if races == 3 {
			var conflict *ConflictError
			if !errors.As(err, &conflict) || kinds.saves != 0 {
				t.Errorf("заказ всё время меняют: %v, записей %d", err, kinds.saves)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		stored, err := fileRows(kinds.file)
		if err != nil {
			t.Fatal(err)
		}
		if want := "1:Белый 2:Красный 9:Синий"; table(got) != want || table(stored) != want || stored[0].Cells[nameField].Value != "Ботинки" {
			t.Errorf("гонок %d: ответ %s, сохранено %s, наименование %q", races, table(got), table(stored), stored[0].Cells[nameField].Value)
		}
	}
}

// Таблица целиком (SaveFile) с правкой строки 2, а во время записи со строки 1 сняли «Получена» и поставили наименование:
// повтор пишет снятый статус, а не прочитанный раньше; клиент сохраняет и новое наименование. Заказ меняют три раза
// подряд — ConflictError. Правка самой строки с кодами — ConflictError, ничего не записано: строка закрыта. Маркировки клиенту
// не открыты — в ответе ему строка «на обработке», без кодов, отметки и коробки, а сохранено всё.
func TestSaveFileStageRace(t *testing.T) {
	received := shoeRow(1, nil)
	received.Stage, received.Marks, received.BoxNo, received.Applied = StageReceived, 10, 7, true
	white := map[string]Cell{"color": okCell("Белый", "Белый")}
	for _, client := range []bool{false, true} {
		for _, races := range []int{0, 1, 3} {
			_, kinds := kindService(t, []Row{received, shoeRow(2, nil)}, nil, sonnet(nil), &fakeModel{name: "second"})
			kinds.file.UpdatedAt = time.Now()
			files := &raceFiles{kindFiles: kinds, races: races, other: func() {
				row := shoeRow(1, map[string]Cell{nameField: okCell("Ботинки", "Ботинки")})
				row.Stage, row.BoxNo = StageProcessing, 7
				kinds.file.TableRows, _ = json.Marshal([]Row{row, shoeRow(2, nil)})
			}}
			svc := NewService(&memoryRepository{}, files, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
			if races == 0 {
				var conflict *ConflictError
				_, _, err := svc.SaveFile(t.Context(), 1, "Sheet1", []Row{shoeRow(1, white), shoeRow(2, nil)}, nil, client)
				if !errors.As(err, &conflict) || !strings.Contains(conflict.Message, "Строка 1 файла: коды уже выданы") || kinds.saves != 0 {
					t.Errorf("клиент %v, правка строки с кодами: %v, записей %d", client, err, kinds.saves)
				}
			}
			got, _, err := svc.SaveFile(t.Context(), 1, "Sheet1", []Row{shoeRow(1, nil), shoeRow(2, white)}, nil, client)
			if races == 3 {
				var conflict *ConflictError
				if !errors.As(err, &conflict) || kinds.saves != 0 {
					t.Errorf("заказ всё время меняют: %v, записей %d", err, kinds.saves)
				}
				continue
			}
			if err != nil {
				t.Fatal(err)
			}
			stored, err := fileRows(kinds.file)
			if err != nil {
				t.Fatal(err)
			}
			stage, marks, name := StageReceived, 10, ""
			if races == 1 {
				stage, marks = StageProcessing, 0
				if client {
					name = "Ботинки"
				}
			}
			check := func(where string, rows []Row, stage string, marks int, applied bool, boxNo int64) {
				t.Helper()
				if row := rows[0]; row.Stage != stage || row.Marks != marks || row.Applied != applied || row.BoxNo != boxNo ||
					rows[1].Cells["color"].Value != "Белый" || row.Cells[nameField].Value != name {
					t.Errorf("%s, клиент %v, гонок %d: статус %q, кодов %d, нанесены %v, коробка %d, цвет строки 2 %q, наименование %q", where, client, races, row.Stage, row.Marks,
						row.Applied, row.BoxNo, rows[1].Cells["color"].Value, row.Cells[nameField].Value)
				}
			}
			check("сохранено", stored, stage, marks, races == 0, 7)
			if client {
				check("ответ", got, StageProcessing, 0, false, 0)
			} else {
				check("ответ", got, stage, marks, races == 0, 7)
			}
		}
	}
}

// Слияние правок страницы, открытой на start, с тем, что другой сохранил раньше неё или во время самой записи (итог один):
// want — «номер:цвет», у полученной строки — ещё «+» и у нанесённой «*».
func TestSaveChangesCases(t *testing.T) {
	row := func(n int, color string) Row { return shoeRow(n, map[string]Cell{"color": okCell(color, color)}) }
	start := func() []Row { return []Row{row(1, "ч"), row(2, "ч"), row(3, "ч")} }
	table := func(rows []Row) string {
		var out []string
		for _, r := range rows {
			text := fmt.Sprintf("%d:%s", r.SourceRow, r.Cells["color"].Value)
			if r.Stage == StageReceived && r.Marks == 6 {
				text += "+"
			}
			if r.Applied {
				text += "*"
			}
			out = append(out, text)
		}
		return strings.Join(out, " ")
	}
	marked := row(1, "ч")
	marked.Stage, marked.Marks, marked.Applied = StageReceived, 6, true
	forged := row(2, "б")
	forged.Stage, forged.Marks, forged.Applied = StageReceived, 6, true
	for _, tc := range []struct {
		name        string
		other, page []Row // сохранил другой; прислала страница
		edit        TableEdit
		want        string
	}{
		{"строки разных людей", []Row{row(1, "ч"), row(2, "к"), row(3, "ч")}, []Row{row(1, "б"), row(2, "ч"), row(3, "ч")}, TableEdit{Changed: []int{1}}, "1:б 2:к 3:ч"},
		{"одна и та же строка — последний", []Row{row(1, "к"), row(2, "ч"), row(3, "ч")}, []Row{row(1, "б"), row(2, "ч"), row(3, "ч")}, TableEdit{Changed: []int{1}}, "1:б 2:ч 3:ч"},
		{"удалил другой, строку не меняли", []Row{row(1, "ч"), row(3, "ч")}, []Row{row(1, "ч"), row(2, "ч"), row(3, "б")}, TableEdit{Changed: []int{3}}, "1:ч 3:б"},
		{"удалил другой, строку меняли", []Row{row(1, "ч"), row(3, "ч")}, []Row{row(1, "ч"), row(2, "б"), row(3, "ч")}, TableEdit{Changed: []int{2}}, "1:ч 2:б 3:ч"},
		{"вернули свою удалённую первую", []Row{row(2, "к"), row(3, "ч")}, start(), TableEdit{Changed: []int{1}}, "1:ч 2:к 3:ч"},
		{"удалили две, вернули обе", []Row{row(3, "ч")}, start(), TableEdit{Changed: []int{2, 1}}, "1:ч 2:ч 3:ч"},
		{"changed пуст", []Row{row(1, "ч"), row(2, "к"), row(3, "ч")}, []Row{row(1, "б"), row(2, "б"), row(3, "б")}, TableEdit{Changed: []int{}}, "1:ч 2:к 3:ч"},
		{"только removed", []Row{row(1, "ч"), row(2, "к"), row(3, "ч")}, []Row{row(2, "ч"), row(3, "ч")}, TableEdit{Removed: []int{1}}, "2:к 3:ч"},
		{"оба удалили одну", []Row{row(1, "ч"), row(3, "ч")}, []Row{row(1, "ч"), row(3, "ч")}, TableEdit{Removed: []int{2}}, "1:ч 3:ч"},
		{"changed и removed вместе — удалена", start(), start(), TableEdit{Changed: []int{2}, Removed: []int{2}}, "1:ч 3:ч"},
		{"строки changed нет в rows — остаётся", start(), []Row{row(1, "ч")}, TableEdit{Changed: []int{2}}, "1:ч 2:ч 3:ч"},
		{"коды выданы и нанесены после открытия, правят другую строку", []Row{marked, row(2, "ч"), row(3, "ч")}, []Row{row(1, "ч"), row(2, "б"), row(3, "ч")}, TableEdit{Changed: []int{2}}, "1:ч+* 2:б 3:ч"},
		{"статус сняли после открытия, присланный не действует", start(), []Row{row(1, "ч"), forged, row(3, "ч")}, TableEdit{Changed: []int{2}}, "1:ч 2:б 3:ч"},
	} {
		for races := range 2 { // 0 — другой сохранил раньше, 1 — во время записи
			_, kinds := kindService(t, start(), nil, sonnet(nil), &fakeModel{name: "second"})
			other := func() { kinds.file.TableRows, _ = json.Marshal(tc.other) }
			if races == 0 {
				other()
			}
			kinds.file.UpdatedAt = time.Now()
			svc := NewService(&memoryRepository{}, &raceFiles{kindFiles: kinds, races: races, other: other}, nil, slotSource(sonnet(nil), &fakeModel{name: "second"}, nil))
			got, _, err := svc.SaveChanges(t.Context(), 1, "Sheet1", tc.page, tc.edit, nil, false)
			if err != nil {
				t.Errorf("%s, гонок %d: %v", tc.name, races, err)
				continue
			}
			stored, err := fileRows(kinds.file)
			if err != nil {
				t.Fatal(err)
			}
			if table(got) != tc.want || table(stored) != tc.want || kinds.saves != 1 {
				t.Errorf("%s, гонок %d: ответ %s, сохранено %s (записей %d), ждали %s", tc.name, races, table(got), table(stored), kinds.saves, tc.want)
			}
		}
	}
}

// Строка с кодами закрыта: другое значение любого поля — правка; другой статус того же значения, пустая ячейка, которой
// не было, и расчёт правила (не ручная правка) — нет; клиенту скрытые от него поля не считаются.
func TestCodesRowEdited(t *testing.T) {
	human := func(value string) Cell { return Cell{Value: value, Status: StatusFixed, By: ByHuman} }
	old := Row{Cells: map[string]Cell{"name": {Value: "Сапоги"}, "color": {Value: "Белый"}, "document": {Value: "ДС 1", By: "правило"}}}
	for _, tc := range []struct {
		name   string
		key    string
		cell   Cell
		client bool
		want   bool
	}{
		{"то же значение, другой статус", "color", human("Белый"), false, false},
		{"другое значение", "color", Cell{Value: "Чёрный"}, false, true},
		{"значение стёрто", "color", Cell{}, false, true},
		{"новое поле пустое", "brand", Cell{}, false, false},
		{"новое поле со значением", "brand", Cell{Value: "X"}, false, true},
		{"расчёт правила другой", "document", Cell{Value: "ДС 2", By: "правило"}, false, false},
		{"ручная правка поля правила", "document", human("ДС 2"), false, true},
		{"сотрудник: наименование", "name", Cell{Value: "Туфли"}, false, true},
		{"клиент: скрытое от него наименование", "name", Cell{Value: "Туфли"}, true, false},
		{"клиент: своё поле", "color", Cell{Value: "Чёрный"}, true, true},
	} {
		next := Row{Cells: maps.Clone(old.Cells)}
		next.Cells[tc.key] = tc.cell
		if got := codesRowEdited(old, next, tc.client); got != tc.want {
			t.Errorf("%s: %v", tc.name, got)
		}
	}
	// Ручное значение поля правила не стереть: расчёт на его месте — другое значение.
	if !codesRowEdited(Row{Cells: map[string]Cell{"document": human("ДС 1")}}, Row{Cells: map[string]Cell{"document": {Value: "ДС 1", By: "правило"}}}, false) {
		t.Error("ручное значение поля правила заменено расчётом")
	}
}
