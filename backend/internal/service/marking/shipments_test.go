package marking

import "testing"

// Текст клиента в CSV карго: значение, которое Excel выполнил бы как формулу, получает апостроф в начале.
func TestCSVText(t *testing.T) {
	for value, want := range map[string]string{
		"":             "",
		"Кроссовки 42": "Кроссовки 42",
		"A-15":         "A-15",
		"=1+1":         "'=1+1",
		"+77011234567": "'+77011234567",
		"-5":           "'-5",
		"@x":           "'@x",
		"\tfoo":        "'\tfoo",
		"\rfoo":        "'\rfoo",
	} {
		if got := csvText(value); got != want {
			t.Errorf("csvText(%q) = %q, ждали %q", value, got, want)
		}
	}
}
