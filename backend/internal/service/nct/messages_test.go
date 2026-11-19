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
		{422, "Request 50537379 is not in DUPLICATE_REVIEW (current=PASSED)", "НКТ не принял данные: заявка уже не ждёт выбора похожих карточек — обновите страницу (код 422)"},
		{422, "error.product.request.duplicate.review.required", "НКТ не принял данные: заявка ждёт решения по похожим карточкам"},
		{422, "error.product.request.on.moderation", "НКТ не принял данные: заявка уже на модерации"},
		{422, `Transition not allowed. Request must be in status: "Cancelled, New, Returned for revision"`, "НКТ не принял данные: в текущем статусе заявку нельзя отправить на модерацию"},
		{422, "Cannot edit request in current status: 'Rejected'", "НКТ не принял данные: заявка отклонена — изменить её нельзя"},
		{422, "Cannot edit request in current status: 'OnModeration'", "НКТ не принял данные: в текущем статусе заявку изменить нельзя"},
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

// Ответ НКТ о заявке (statusDetail) показывается по-русски; русский и незнакомый текст, остальные поля — как есть.
func TestStatusDetailView(t *testing.T) {
	for raw, want := range map[string]string{
		`{"code":"rejected","comment":"The request was rejected: this product card already exists"}`: `{"code":"rejected","comment":"Заявка отклонена: такая карточка товара уже есть в НКТ"}`,
		`{"reason":"Potential duplicate products found."}`:                                           `{"reason":"В НКТ есть похожие карточки — выберите одну из них или продолжите с новой"}`,
		`{"comment":"Нет ОПФ","revisionDetails":[{"attributeCode":"a4282e5d","comment":"x"}]}`:       `{"comment":"Нет ОПФ","revisionDetails":[{"attributeCode":"a4282e5d","comment":"x"}]}`,
		`{"comment":"Something new happened"}`:                                                       `{"comment":"Something new happened"}`,
		`{}`:                                                                                         `{}`,
	} {
		if got := string(statusDetailView([]byte(raw))); got != want {
			t.Errorf("%s →\n  получили %s\n  ждали    %s", raw, got, want)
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
		// Сохранено до перевода: английский ответ внутри уже понятного сообщения.
		"НКТ не принял данные: error.product.request.duplicate.review.required (код 422)": "НКТ не принял данные: заявка ждёт решения по похожим карточкам",
		"НКТ не принял данные: Something new happened (код 422)":                          "НКТ не принял данные: Something new happened (код 422)",
		"НКТ не принял данные: заявка уже на модерации (код 422)":                          "НКТ не принял данные: заявка уже на модерации (код 422)",
	} {
		if got := legacyMessage(text); !strings.Contains(got, want) {
			t.Errorf("%q → %q, ждали %q", text, got, want)
		}
	}
}
