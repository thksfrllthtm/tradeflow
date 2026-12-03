package marking

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// robotRow — строка таблицы после правила; set меняет ячейки после ApplyRules (как правка человека).
func robotRow(upper, kind, gender, child, sizes string, set map[string]Cell) RobotRow {
	row := ruleRow(upper, kind, gender, child, sizes)
	row.SourceRow = 2
	row.Cells["article"] = Cell{Value: "TEST-001", Status: StatusOK}
	row.Cells["color"] = Cell{Value: "Черный", Status: StatusOK}
	rows := []Row{row}
	rules := defaultRules()
	ApplyRules(rows, rules)
	for key, cell := range set {
		rows[0].Cells[key] = cell
	}
	return RobotRows(rows, rules)[0]
}

func human(value string) Cell { return Cell{Value: value, Status: StatusOK, By: ByHuman} }

var (
	adultDoc   = &RobotDoc{Number: "ЕАЭС № BY/112 11.01. ТР017 122.01 32853", IssuedAt: "2026-07-10", ExpiresAt: "2028-07-13"}
	adultMaker = &RobotManufacturer{Name: "温州市鹿城区嘉昇电子商务商行|Wenzhou Lucheng District Jiasheng E-commerce Firm",
		TaxID: "923303027519", Address: "Room 705, No. 12A2656, Jinmei Commercial Building, No. 168, Fudong Road, Nanhui Street, Lucheng District, Wenzhou City, Zhejiang Province"}
	childMaker = &RobotManufacturer{Name: "台州凌豪鞋业有限公司|Taizhou Linghao Shoes Co., Ltd.", TaxID: "91331081224",
		Address: "Shannanqian Village, Chengdong Street, Wenling City, Taizhou City, Zhejiang Province"}
)

func classification(gpc string, pairs ...string) []RobotSize {
	var out []RobotSize
	for i := 0; i < len(pairs); i += 2 {
		out = append(out, RobotSize{Size: pairs[i], Category: "301811", TNVED: pairs[i+1], GPC: gpc})
	}
	return out
}

func TestRobotRows(t *testing.T) {
	for _, tc := range []struct {
		name     string
		row      RobotRow
		want     RobotRow // SourceRow, Article, Color не сравниваются
		problems []string // части причин; nil — без причин
	}{
		{"по правилу", robotRow("Кожа", "Ботинки", "Женский", "Нет", women36to41, nil), RobotRow{
			Sizes: []string{"36", "37", "38", "39", "40", "41"}, ConformityDoc: adultDoc, Manufacturer: adultMaker,
			SizeClassification: classification("10001076", "36", "6403911100", "37", "6403911100", "38", "6403911800",
				"39", "6403911800", "40", "6403911800", "41", "6403911800")}, nil},
		{"детская без документа", robotRow("Текстиль", "Кеды", "Детский", "Да", "30-1, 31-1", nil), RobotRow{
			Sizes: []string{"30", "31"}, Manufacturer: childMaker,
			SizeClassification: []RobotSize{{Size: "30", Category: "301812", TNVED: "6404199000", GPC: "10001076"},
				{Size: "31", Category: "301812", TNVED: "6404199000", GPC: "10001076"}}}, []string{"Документ не заполнен"}},
		{"ТН ВЭД с «?»", robotRow("Кожа", "Сапоги", "Мужской", "Нет", "36-1, 40-1", nil), RobotRow{
			Sizes: []string{"36", "40"}, ConformityDoc: adultDoc, Manufacturer: adultMaker}, []string{"ТН ВЭД для размеров 40 не указан"}},
		{"документ человека", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"document": human("Сертификат ЕАЭС KG 417/043.CN.02.12718, 11.07.2025 – 10.07.2028")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: &RobotDoc{Number: "ЕАЭС KG 417/043.CN.02.12718", IssuedAt: "2025-07-11", ExpiresAt: "2028-07-10"},
			Manufacturer: adultMaker, SizeClassification: classification("10001076", "36", "6403911100")}, nil},
		{"документ человека с «до»", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"document": human("Декларация № 5, до 01.02.2027")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: &RobotDoc{Number: "№ 5", ExpiresAt: "2027-02-01"},
			Manufacturer: adultMaker, SizeClassification: classification("10001076", "36", "6403911100")}, nil},
		{"документ человека не разобран", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"document": human("ЕАЭС 1, 99.99.2026 – 01.01.2027")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: &RobotDoc{Number: "ЕАЭС 1, 99.99.2026 – 01.01.2027"},
			Manufacturer: adultMaker, SizeClassification: classification("10001076", "36", "6403911100")}, nil},
		{"свой производитель", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"producer": human("ООО Обувь")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: adultDoc, Manufacturer: &RobotManufacturer{Name: "ООО Обувь"},
			SizeClassification: classification("10001076", "36", "6403911100")}, nil},
		{"производитель из правила вписан вручную", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"producer": human(childMaker.Name)}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: adultDoc, Manufacturer: childMaker,
			SizeClassification: classification("10001076", "36", "6403911100")}, nil},
		{"сдвоенные", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-37-2, 38-39-2", map[string]Cell{
			"tnved": human("36/37: 6403911100; 38/39: 6403911800")}), RobotRow{
			Sizes: []string{"36-37", "38-39"}, ConformityDoc: adultDoc, Manufacturer: adultMaker,
			SizeClassification: classification("10001076", "36-37", "6403911100", "38-39", "6403911800")}, nil},
		{"диапазон через дефис без пробелов", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1, 37-1, 38-1", map[string]Cell{
			"tnved": human("36-37: 6403911100; 38: 6403911800")}), RobotRow{
			Sizes: []string{"36", "37", "38"}, ConformityDoc: adultDoc, Manufacturer: adultMaker,
			SizeClassification: classification("10001076", "36", "6403911100", "37", "6403911100", "38", "6403911800")}, nil},
		{"размеры не совпадают", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1, 37-1, 38-1", map[string]Cell{
			"tnved": human("36: 6403911100; 38: 6403911800")}), RobotRow{
			Sizes: []string{"36", "37", "38"}, ConformityDoc: adultDoc, Manufacturer: adultMaker},
			[]string{"ТН ВЭД по размерам не совпадает с размерным рядом"}},
		{"лишний размер в ТН ВЭД", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"tnved": human("36–37: 6403911100")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: adultDoc, Manufacturer: adultMaker},
			[]string{"ТН ВЭД по размерам не совпадает с размерным рядом"}},
		{"размеры не разобраны", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-41", nil), RobotRow{
			Sizes: []string{}, ConformityDoc: adultDoc, Manufacturer: adultMaker}, []string{"Размеры не разобраны: «36-41»"}},
		{"КП ВЭД не из списка", robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", map[string]Cell{
			"kpved": human("15.20.99")}), RobotRow{
			Sizes: []string{"36"}, ConformityDoc: adultDoc, Manufacturer: adultMaker}, []string{"КП ВЭД «15.20.99» нет в списке m-ark.asia"}},
		{"без материала", robotRow("", "Ботинки", "Женский", "", "36-1", nil), RobotRow{Sizes: []string{"36"}},
			[]string{"Документ не заполнен", "Производитель не заполнен", "КП ВЭД не заполнен"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.row
			for _, part := range tc.problems {
				if !strings.Contains(strings.Join(got.Problems, " | "), part) {
					t.Errorf("причины %q, ожидалась «%s»", got.Problems, part)
				}
			}
			if tc.problems == nil && len(got.Problems) != 0 {
				t.Errorf("причины %q", got.Problems)
			}
			got.SourceRow, got.Article, got.Color, got.Problems = 0, "", "", nil
			if !reflect.DeepEqual(got, tc.want) {
				g, _ := json.Marshal(got)
				w, _ := json.Marshal(tc.want)
				t.Errorf("\n получено %s\nожидалось %s", g, w)
			}
		})
	}
}

// Форма JSON — контракт с роботом: null вместо пустых объектов, problems и sizes — всегда массивы.
func TestRobotRowsJSON(t *testing.T) {
	ok := robotRow("Кожа", "Ботинки", "Женский", "Нет", "36-1", nil)
	encoded, _ := json.Marshal(ok)
	want := `{"sourceRow":2,"article":"TEST-001","color":"Черный","sizes":["36"],` +
		`"conformityDoc":{"number":"ЕАЭС № BY/112 11.01. ТР017 122.01 32853","issuedAt":"2026-07-10","expiresAt":"2028-07-13"},` +
		`"manufacturer":{"name":"` + adultMaker.Name + `","taxId":"923303027519","address":"` + adultMaker.Address + `"},` +
		`"sizeClassification":[{"size":"36","category":"301811","tnved":"6403911100","gpc":"10001076"}],"problems":[]}`
	if string(encoded) != want {
		t.Errorf("\n получено %s\nожидалось %s", encoded, want)
	}
	empty, _ := json.Marshal(RobotRows([]Row{{SourceRow: 3}}, defaultRules())[0])
	for _, part := range []string{`"sizes":[]`, `"conformityDoc":null`, `"manufacturer":null`, `"sizeClassification":null`, `"problems":["`} {
		if !strings.Contains(string(empty), part) {
			t.Errorf("%s: нет %s", empty, part)
		}
	}
	if rows := RobotRows(nil, defaultRules()); rows == nil {
		t.Error("пустая таблица — не []")
	}
}
