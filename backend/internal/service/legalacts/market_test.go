package legalacts

import (
	"testing"
	"time"
)

// Код в области применения (группа или позиция), глубже кода запроса, исключение снимает регламент, ещё не
// вступивший — Upcoming; регламент узнаётся по номеру в тексте меры.
func TestMarketMatches(t *testing.T) {
	saved := marketRegulations
	defer func() { marketRegulations = saved }()
	marketRegulations = []MarketRegulation{
		{ID: "tr-021", TR: "ТР ТС 021/2011", Codes: []MarketCode{{Code: "22"}, {Code: "0808"}}, Exclusions: []MarketExclusion{{Codes: []string{"2207"}}}},
		{ID: "tr-047", TR: "ТР ЕАЭС 047/2018", ValidFrom: "2027-01-01", Codes: []MarketCode{{Code: "2203"}}},
	}
	now := time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC)
	matches := MarketMatches("2203000100", "", now)
	if len(matches) != 2 || matches[0].Regulation.ID != "tr-021" || matches[1].Regulation.ID != "tr-047" || !matches[1].Upcoming || matches[0].Upcoming {
		t.Fatalf("пиво: %+v", matches)
	}
	if matches := MarketMatches("2207100000", "", now); len(matches) != 0 {
		t.Errorf("исключение области применения: %+v", matches)
	}
	if matches := MarketMatches("08", "", now); len(matches) != 1 || !matches[0].Deeper {
		t.Errorf("код запроса шире позиции: %+v", matches)
	}
	if !MarketRegulationIn("Декларация соответствия ТР ТС 021/2011 «О безопасности пищевой продукции»") || MarketRegulationIn("ДС ТР ТС 010/2011") {
		t.Error("регламент по номеру в мере")
	}
}

// Настоящий файл: ТР ТС 012 — только по описанию с признаками взрывозащиты (любой код), ТР ЕАЭС 041 без даты —
// не срабатывает, ТР ТС 021 — по коду.
func TestMarketRegulationsFile(t *testing.T) {
	now := time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC)
	ids := func(code, description string) map[string]bool {
		found := map[string]bool{}
		for _, match := range MarketMatches(code, description, now) {
			found[match.Regulation.ID] = true
		}
		return found
	}
	for _, description := range []string{"Электродвигатель взрывозащищённый 1Ex d IIB T4", "Светильник Ex-исполнения", "для взрыво-опасных зон", "ВЗРЫВОЗАЩИЩЕННЫЙ насос"} {
		if !ids("8501520009", description)["tr-012"] {
			t.Errorf("ТР 012 не сработал: %s", description)
		}
	}
	for _, description := range []string{"Электродвигатель асинхронный 5,5 кВт", "Express-доставка, Exxon", ""} {
		if ids("8501520009", description)["tr-012"] {
			t.Errorf("ТР 012 сработал без признаков взрывозащиты: %q", description)
		}
	}
	if ids("2801100000", "хлор")["tr-041"] || ids("3102101000", "карбамид")["tr-039"] {
		t.Error("ТР ЕАЭС 041/039 без даты вступления не должны срабатывать")
	}
	if !ids("0808108006", "яблоки")["tr-021"] {
		t.Error("ТР ТС 021 для яблок")
	}
}
