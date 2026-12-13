package marking

import (
	"strings"
	"testing"
)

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
