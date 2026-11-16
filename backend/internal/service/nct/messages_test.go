package nct

import (
	"strings"
	"testing"
)

// Ответы НКТ сотруднику — по-русски, поле названо колонкой таблицы; русский ответ НКТ — как есть.
func TestFriendlyMessage(t *testing.T) {
	for _, tc := range []struct {
		status        int
		message, want string
	}{
		{422, "'Country of origin' is required", "НКТ не принял данные: не заполнено поле «Страна происхождения» — заполните его в таблице и отправьте снова (код 422)"},
		{422, "Field 'size' must be between 1 and 100", "поле «size» — допустимо от 1 до 100"},
		{400, "'Manufacturer name' is required; 'TN VED code' is invalid.", "не заполнено поле «Наименование производителя» — заполните его в таблице и отправьте снова; неверное значение поля «ТН ВЭД»"},
		{422, "Заполните обязательное поле «Страна происхождения»", "НКТ не принял данные: Заполните обязательное поле «Страна происхождения» (код 422)"},
		{404, "Request 4125 not found", "НКТ не нашёл заявку или карточку (код 404)"},
		{422, "Something new happened", "НКТ не принял данные: Something new happened (код 422)"},
		{401, "", "НКТ не принял ключ API компании"},
		{503, "Service Unavailable", "НКТ временно не работает (ошибка 503 на их стороне)"},
		{429, "", "повторите через минуту"},
	} {
		if got := (&APIError{Status: tc.status, Message: tc.message}).Error(); !strings.Contains(got, tc.want) {
			t.Errorf("%d %q:\n  получили %q\n  ждали    %q", tc.status, tc.message, got, tc.want)
		}
	}
}

// Ошибки, сохранённые в строках до понятных сообщений, показываются по-новому; новые и чужие тексты — как есть.
func TestLegacyMessage(t *testing.T) {
	for text, want := range map[string]string{
		"НКТ (422): 'Country of origin' is required": "не заполнено поле «Страна происхождения»",
		"НКТ ответил кодом 502":                      "НКТ временно не работает (ошибка 502",
		"НКТ не принял ключ API (401)":               "НКТ не принял ключ API компании (код 401)",
		"Подтвердите ОКТРУ перед отправкой":          "Подтвердите ОКТРУ перед отправкой",
	} {
		if got := legacyMessage(text); !strings.Contains(got, want) {
			t.Errorf("%q → %q, ждали %q", text, got, want)
		}
	}
}
