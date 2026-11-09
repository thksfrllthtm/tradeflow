package tnvedagent

import (
	"testing"
)

// Один акт у справки и у локальной базы — один ключ: номер и год принятия, а не формулировка.
func TestActKey(t *testing.T) {
	for text, want := range map[string]string{
		"Решение КТС №299 от 28.05.2010":                                                  "299/2010",
		"Решение Комиссии таможенного союза от 28 мая 2010 года № 299.":                   "299/2010",
		"Решение Коллегии ЕЭК №6 от 16.01.2018 (ТР ТС 010/2011)":                          "6/2018",
		"Приказ Министра торговли и интеграции РК от 26 мая 2026 года № 199-НҚ.":          "199/2026",
		"Решение Коллегии Евразийской экономической комиссии от 16 января 2018 года № 6.": "6/2018",
	} {
		if got := actKey(text, "https://x"); got != want {
			t.Errorf("%s: %s, want %s", text, got, want)
		}
	}
	if got := actKey("Правила условного выпуска", "https://adilet.zan.kz/rus/docs/V1800017011"); got != "https://adilet.zan.kz/rus/docs/V1800017011" {
		t.Errorf("без номера — адрес: %s", got)
	}
}

// Акты: общий, только у справки, только у локальной базы — с числом позиций.
func TestCompareActs(t *testing.T) {
	tnved := []documentsTask{
		{title: "Решение КТС №299 от 28.05.2010", positions: []actMatch{{}, {}}},
		{title: "Решение Коллегии ЕЭК №30 от 21.04.2015 «О мерах нетарифного регулирования»"},
	}
	local := []localAct{
		{task: documentsTask{title: "Решение Комиссии таможенного союза от 28 мая 2010 года № 299.", positions: []actMatch{{}}}},
		{task: documentsTask{title: "Приказ Министра торговли и интеграции РК от 26 мая 2026 года № 199-НҚ.", positions: []actMatch{{}, {}, {}}}},
	}
	acts := compareActs(tnved, local)
	if len(acts) != 3 {
		t.Fatalf("acts: %+v", acts)
	}
	if acts[0].Side != "both" || acts[0].TNVEDPositions != 2 || acts[0].LocalPositions != 1 || acts[1].Side != "tnved" || acts[2].Side != "local" || acts[2].LocalPositions != 3 {
		t.Errorf("acts: %+v", acts)
	}
}

// Меры: «нужно» против «не относится» или отсутствия — расхождение в свою сторону; разные «возможно» —
// maybe; совпадение — same; у акта несколько записей — лучшая оценка.
func TestCompareMeasures(t *testing.T) {
	tnved := []AgentDocument{
		{Kind: "dc", Act: "Решение Коллегии ЕЭК №6 от 16.01.2018", Measure: "ДС ТР ТС 010", Applies: "yes", Basis: "из 8418"},
		{Kind: "other", Act: "Решение КТС №299 от 28.05.2010", Measure: "Санэпиднадзор", Applies: "no"},
		{Kind: "other", Act: "Решение КТС №299 от 28.05.2010", Measure: "Санэпиднадзор (п. 1)", Applies: "maybe"},
		{Kind: "conditional", Act: "Правила", Measure: "Условный выпуск", Applies: "yes"},
	}
	local := []AgentDocument{
		{Kind: "dc", Act: "Решение Коллегии Евразийской экономической комиссии от 16 января 2018 года № 6.", Measure: "ДС", Applies: "no"},
		{Kind: "other", Act: "Решение Комиссии таможенного союза от 28 мая 2010 года № 299.", Measure: "Санэпиднадзор", Applies: "maybe"},
		{Kind: "other", Act: "Приказ МТИ РК от 26 мая 2026 года № 199-НҚ", Measure: "Маркировка", Applies: "yes", Basis: "разлитых в бутылки"},
		{Kind: "conditional", Act: "Правила условного выпуска", Measure: "Условный выпуск", Applies: "yes"},
	}
	types := map[string]string{}
	for _, difference := range compareMeasures(tnved, local) {
		types[difference.Key] = difference.Type
		if difference.Key == "199/2026|other" && (difference.LocalBasis != "разлитых в бутылки" || difference.TNVEDApplies != "") {
			t.Errorf("маркировка: %+v", difference)
		}
	}
	want := map[string]string{"6/2018|dc": "needs_tnved_only", "299/2010|other": "same", "199/2026|other": "needs_local_only", "conditional": "same"}
	for key, value := range want {
		if types[key] != value {
			t.Errorf("%s: %s, want %s (all %v)", key, types[key], value, types)
		}
	}
}

// «Нужно» у справки при «для рынка» у локальной базы — известное различие, не расхождение по «нужно».
func TestCompareMeasuresKnown(t *testing.T) {
	differences := compareMeasures(
		[]AgentDocument{{Kind: "dc", Act: "Решение КТС №880 от 09.12.2011", Measure: "ДС ТР ТС 021/2011", Applies: "yes"}},
		[]AgentDocument{{Kind: "dc", Act: "Решение Комиссии таможенного союза от 9 декабря 2011 года № 880.", Measure: "ДС ТР ТС 021/2011", Applies: "market"}},
	)
	if len(differences) != 1 || differences[0].Type != "known" {
		t.Errorf("known: %+v", differences)
	}
}
