package legalacts

import (
	"reflect"
	"strings"
	"testing"
)

// Кандидаты: по текущей номенклатуре (самое длинное общее начало, не короче 6 знаков), иначе по корреляции
// ВТамО для исчезнувшей субпозиции; без того и другого — нет.
func TestSuggestCodes(t *testing.T) {
	current := []string{"3004410000", "3004420000", "9403700002", "9403700003", "9403700008", "9403990000"}
	codes, source := suggestCodes("9403700009", current)
	if !reflect.DeepEqual(codes, []string{"9403700002", "9403700003", "9403700008"}) || !strings.HasPrefix(source, "номенклатура: действующие коды с тем же началом 9403 70 00") {
		t.Errorf("мебель: %v %s", codes, source)
	}
	// Субпозиции 3004 40 в HS2022 нет (разделена на 3004 41–49) — корреляция ВТамО; часть, ушедшая в 3006 93, — в
	// чужой позиции и не предлагается.
	codes, source = suggestCodes("3004400009", current)
	if !reflect.DeepEqual(codes, []string{"300441", "300442", "300443", "300449"}) || !strings.HasPrefix(source, "корреляция ВТамО HS") {
		t.Errorf("лекарства: %v %s", codes, source)
	}
	if codes, source := suggestCodes("77", current); codes != nil || source != "" {
		t.Errorf("группа 77: %v %s", codes, source)
	}
}
