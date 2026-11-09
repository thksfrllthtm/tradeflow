package legalacts

import (
	"testing"
	"time"
)

// Срок акта переходит на строки без своей даты введения, дата позиции (маркировка) остаётся своей; код не из
// номенклатуры помечается для администратора и не переназначается.
func TestMeasureItems(t *testing.T) {
	codes := []string{"1001190000", "2202910000", "8418102001", "8418102009"}
	known := nomenclature{prefixes: nomenclaturePrefixes(codes), codes: codes}
	act := RegistryAct{ID: "kz-ban-wheat-273", ValidFrom: "2026-07-27", ValidTo: "2027-01-26", ValidToEstimated: true}
	marking := time.Date(2026, time.September, 1, 0, 0, 0, 0, time.UTC)
	report := ParseReport{}
	rows := measureItems([]Item{
		{CodePrefix: "1001", Quote: "пшеницы … 1001"},
		{CodePrefix: "2202910000", ValidFrom: marking, Quote: "пиво"},
		{CodePrefix: "8418101000", Quote: "старый код"},
	}, act, known, &report)
	if rows[0].ValidFrom == nil || rows[0].ValidFrom.Format("2006-01-02") != "2026-07-27" || rows[0].ValidTo.Format("2006-01-02") != "2027-01-26" ||
		!rows[0].ValidToEstimated || rows[0].NeedsReview {
		t.Errorf("пшеница: %+v", rows[0])
	}
	if !rows[1].ValidFrom.Equal(marking) {
		t.Errorf("дата позиции: %v", rows[1].ValidFrom)
	}
	if !rows[2].NeedsReview || rows[2].CodePrefix != "8418101000" || report.NotInNomenclature != 1 || report.NotInNomenclatureSamples[0] != "8418101000" {
		t.Errorf("код не из номенклатуры: %+v, %+v", rows[2], report)
	}
	if rows[2].SuggestionStatus != "proposed" || len(rows[2].SuggestedCodes) != 2 || rows[2].SuggestedCodes[0] != "8418102001" || report.Suggested != 1 {
		t.Errorf("предложение нового кода: %+v", rows[2])
	}
	// Без сроков у акта — пустые даты, а не нулевые.
	rows = measureItems([]Item{{CodePrefix: "1001", Quote: "x"}}, RegistryAct{}, known, &ParseReport{})
	if rows[0].ValidFrom != nil || rows[0].ValidTo != nil {
		t.Errorf("пустые даты: %+v", rows[0])
	}
}
