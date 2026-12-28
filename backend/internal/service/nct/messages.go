package nct

// Понятный текст ошибки НКТ для сотрудника: английские ответы API («'Country of origin' is required») — по-русски,
// поле — названием колонки таблицы партии и что сделать. Русский ответ НКТ остаётся как есть; незнакомый английский —
// тоже, с пояснением по коду ответа.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// nctFieldNames — поля НКТ (английское название или код атрибута, в нижнем регистре) → колонка таблицы партии.
var nctFieldNames = map[string]string{
	"country of origin": "Страна происхождения", "country": "Страна происхождения",
	"name (ru)": "Полное наименование (рус)", "full name (ru)": "Полное наименование (рус)", "name_ru": "Полное наименование (рус)", "product name": "Полное наименование (рус)",
	"name (kz)": "Полное наименование (қаз)", "full name (kz)": "Полное наименование (қаз)", "name_kk": "Полное наименование (қаз)",
	"short name": "Краткое наименование (рус)", "short name (ru)": "Краткое наименование (рус)", "short_name_ru": "Краткое наименование (рус)",
	"unit of measure": "Единица измерения", "measure unit": "Единица измерения", "measure_unit": "Единица измерения",
	"quantity": "Количественное значение",
	"tn ved":   "ТН ВЭД", "tnved": "ТН ВЭД", "tn ved code": "ТН ВЭД", "hs code": "ТН ВЭД",
	"manufacturer": "Наименование производителя", "manufacturer name": "Наименование производителя", "a4282e5d": "Наименование производителя",
	"oktru": "ОКТРУ", "oktru code": "ОКТРУ", "category": "ОКТРУ",
	"gtin": "GTIN",
}

func fieldName(raw string) string {
	raw = strings.Trim(strings.TrimSpace(raw), `'"«»`)
	if name, ok := nctFieldNames[strings.ToLower(raw)]; ok {
		return name
	}
	return raw
}

// nctPhrases — шаблоны английских ответов НКТ; %s — поле, %[2]s и %[3]s — числа.
var nctPhrases = []struct {
	re   *regexp.Regexp
	text string
}{
	{regexp.MustCompile(`(?i)^(?:field |attribute )?(.+?) (?:is required|is mandatory|must not be (?:blank|empty|null))$`), "не заполнено поле «%s» — заполните его в таблице и отправьте снова"},
	{regexp.MustCompile(`(?i)^(?:field |attribute )?(.+?) must be between (\S+) and (\S+)$`), "поле «%s» — допустимо от %s до %s"},
	{regexp.MustCompile(`(?i)^(?:field |attribute )?(.+?) (?:is invalid|has invalid (?:value|format)|is not valid)$`), "неверное значение поля «%s» — исправьте его в таблице"},
	{regexp.MustCompile(`(?i)^(?:field |attribute )?(.+?) not found in dictionary$`), "значения поля «%s» нет в справочнике НКТ — выберите значение из справочника"},
	{regexp.MustCompile(`(?i)potential duplicate products? found`), "в НКТ есть похожие карточки — выберите одну из них или продолжите с новой"},
	{regexp.MustCompile(`(?i)rejected: this product card already exists`), "заявка отклонена: такая карточка товара уже есть в НКТ"},
	{regexp.MustCompile(`(?i)already exists`), "такая карточка или заявка уже есть в НКТ"},
	{regexp.MustCompile(`(?i)is not in DUPLICATE_REVIEW`), "заявка уже не ждёт выбора похожих карточек — обновите страницу"},
	// Ответы НКТ на повторную отправку (партия 357-78, 2026-11-18).
	{regexp.MustCompile(`(?i)duplicate\.review\.required`), "заявка ждёт решения по похожим карточкам — продолжите с новой карточкой или выберите существующую"},
	{regexp.MustCompile(`(?i)request\.on\.moderation`), "заявка уже на модерации — изменить её сейчас нельзя, дождитесь ответа НКТ"},
	{regexp.MustCompile(`(?i)transition not allowed`), "в текущем статусе заявку нельзя отправить на модерацию — только новую, отозванную или возвращённую на доработку"},
	{regexp.MustCompile(`(?i)cannot edit request in current status:? '?rejected`), "заявка отклонена — изменить её нельзя; если NTIN нет, нажмите «Создать заново»"},
	{regexp.MustCompile(`(?i)cannot edit request`), "в текущем статусе заявку изменить нельзя — обновите страницу"},
	{regexp.MustCompile(`(?i)not found`), "НКТ не нашёл заявку или карточку"},
}

// translatePhrase — одна фраза ответа по-русски; незнакомая — как есть и false.
func translatePhrase(phrase string) (string, bool) {
	phrase = strings.TrimRight(strings.TrimSpace(phrase), ".")
	for _, p := range nctPhrases {
		m := p.re.FindStringSubmatch(phrase)
		if m == nil {
			continue
		}
		args := []any{}
		for i, group := range m[1:] {
			if i == 0 {
				group = fieldName(group)
			}
			args = append(args, group)
		}
		return fmt.Sprintf(p.text, args...), true
	}
	return phrase, false
}

// statusDetailView — ответ НКТ о заявке для показа: английские comment и reason («The request was rejected: this
// product card already exists») — по-русски, с заглавной буквы. Русский и незнакомый текст, остальные поля — как есть.
func statusDetailView(raw json.RawMessage) json.RawMessage {
	var detail map[string]json.RawMessage
	if json.Unmarshal(raw, &detail) != nil {
		return raw
	}
	changed := false
	for _, key := range []string{"comment", "reason"} {
		var text string
		if json.Unmarshal(detail[key], &text) != nil || text == "" || hasCyrillic(text) {
			continue
		}
		translated, ok := translatePhrase(text)
		if !ok {
			continue
		}
		first, size := utf8.DecodeRuneInString(translated)
		detail[key], _ = json.Marshal(string(unicode.ToUpper(first)) + translated[size:])
		changed = true
	}
	if !changed {
		return raw
	}
	out, err := json.Marshal(detail)
	if err != nil {
		return raw
	}
	return out
}

// friendlyMessage — текст ошибки НКТ для строки партии и тостов.
func friendlyMessage(status int, message string) string {
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return fmt.Sprintf("НКТ не принял ключ API компании (код %d) — проверьте ключ NCT_API_KEY_<компания> на сервере", status)
	case status == http.StatusTooManyRequests:
		return "НКТ просит отправлять реже (код 429) — повторите через минуту"
	case status >= 500:
		return fmt.Sprintf("НКТ временно не работает (ошибка %d на их стороне) — повторите позже", status)
	}
	message = strings.TrimSpace(message)
	if message == "" {
		return fmt.Sprintf("НКТ не принял данные (код %d)", status)
	}
	if !hasCyrillic(message) {
		// Несколько ошибок в одном ответе — через «;» или перевод строки.
		parts := strings.FieldsFunc(message, func(r rune) bool { return r == ';' || r == '\n' })
		for i, part := range parts {
			parts[i], _ = translatePhrase(part)
		}
		message = strings.Join(parts, "; ")
	}
	return fmt.Sprintf("НКТ не принял данные: %s (код %d)", message, status)
}

// legacyError — текст ошибки, сохранённый в строке партии до понятных сообщений: «НКТ (422): 'Country of origin' is
// required», «НКТ ответил кодом 500», «НКТ не принял ключ API (401)», а также «НКТ не принял данные: <английский ответ,
// перевода которого тогда не было> (код 422)».
var legacyError = regexp.MustCompile(`^НКТ (?:\((\d{3})\): (.*)|ответил кодом (\d{3})|не принял ключ API \((\d{3})\)|не принял данные: ([^А-Яа-яЁё]*) \(код (\d{3})\))$`)

// legacyMessage — сохранённая ошибка строки для показа: старый формат — понятным текстом, остальное — как есть.
func legacyMessage(text string) string {
	m := legacyError.FindStringSubmatch(text)
	if m == nil {
		return text
	}
	status := 0
	fmt.Sscan(m[1]+m[3]+m[4]+m[6], &status)
	return friendlyMessage(status, m[2]+m[5])
}
