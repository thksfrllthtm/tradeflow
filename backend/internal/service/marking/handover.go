package marking

// Данные акта приёма-передачи импортёра клиенту: проверяются и сохраняются вместе с операцией (CreateImporterOperation), в
// ИС МПТ не отправляются.

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// HandoverDetails — данные акта приёма-передачи: продавец (импортёр), документ и покупатели (клиенты заказов).
type HandoverDetails struct {
	SellerBin     string          `json:"sellerBin"`
	OperationType string          `json:"operationType"` // из handoverOperations
	PaperNumber   string          `json:"paperNumber"`   // необязательно
	PaperDate     string          `json:"paperDate"`     // ГГГГ-ММ-ДД, необязательно
	Buyers        []HandoverBuyer `json:"buyers"`
}

// HandoverBuyer — покупатель: клиент заказа. Name — имя из базы, присланное не используется.
type HandoverBuyer struct {
	ClientID int64  `json:"clientId"`
	Name     string `json:"name"`
	Bin      string `json:"bin"`
}

// handoverOperations — допустимые типы операции акта.
var handoverOperations = []string{"Реализация"}

// binRe — ИИН или БИН.
var binRe = regexp.MustCompile(`^\d{12}$`)

// validate обрезает пробелы во всех строках данных и проверяет их; buyers — ровно по одному на каждого клиента clients,
// имена — из clients, порядок — по ClientID. Поле ошибки — путь в JSON запроса: details.sellerBin, details.buyers.0.bin
// (номер — как в запросе).
func (d *HandoverDetails) validate(clients []repository.MarkingOrderClient) error {
	fail := func(field, format string, args ...any) error {
		return &service.ValidationError{Field: "details." + field, Message: fmt.Sprintf(format, args...)}
	}
	for _, s := range []*string{&d.SellerBin, &d.OperationType, &d.PaperNumber, &d.PaperDate} {
		*s = clean(*s)
	}
	switch {
	case !binRe.MatchString(d.SellerBin):
		return fail("sellerBin", "ИИН/БИН продавца — 12 цифр")
	case !slices.Contains(handoverOperations, d.OperationType):
		return fail("operationType", "Выберите тип операции")
	case utf8.RuneCountInString(d.PaperNumber) > maxCirculationText:
		return fail("paperNumber", "Номер бумажного документа длиннее %d символов", maxCirculationText)
	case unprintable(d.PaperNumber):
		return fail("paperNumber", "В номере бумажного документа есть непечатаемые символы")
	case d.PaperDate != "" && !isTime(time.DateOnly, d.PaperDate):
		return fail("paperDate", "Дата бумажного документа указана неверно")
	}

	names := make(map[int64]string, len(clients)) // клиенты, которых в buyers ещё не было
	for _, client := range clients {
		names[client.ID] = client.Name
	}
	changed := fail("buyers", "Покупатели в заказах изменились: обновите страницу")
	for i := range d.Buyers {
		buyer := &d.Buyers[i]
		name, ok := names[buyer.ClientID]
		if !ok {
			return changed
		}
		delete(names, buyer.ClientID)
		buyer.Name, buyer.Bin = name, clean(buyer.Bin)
	}
	if len(names) > 0 {
		return changed
	}
	for i, buyer := range d.Buyers {
		if !binRe.MatchString(buyer.Bin) {
			return fail(fmt.Sprintf("buyers.%d.bin", i), "ИИН/БИН покупателя — 12 цифр")
		}
	}
	if d.Buyers == nil {
		d.Buyers = []HandoverBuyer{} // клиентов нет — в JSON [], а не null
	}
	slices.SortFunc(d.Buyers, func(a, b HandoverBuyer) int { return cmp.Compare(a.ClientID, b.ClientID) })
	return nil
}
