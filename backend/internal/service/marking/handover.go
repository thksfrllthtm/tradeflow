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

// HandoverDetails — данные акта приёма-передачи: продавец (импортёр), документ и покупатели (клиенты заказов или те, кому
// импортёр передаёт их строки вместо них).
type HandoverDetails struct {
	SellerBin     string          `json:"sellerBin"`
	OperationType string          `json:"operationType"` // из handoverOperations
	PaperNumber   string          `json:"paperNumber"`   // необязательно
	PaperDate     string          `json:"paperDate"`     // ГГГГ-ММ-ДД, необязательно
	Buyers        []HandoverBuyer `json:"buyers"`
}

// HandoverBuyer — покупатель. OrderClientID — клиент заказа, чьи строки ему уходят, если это не он сам (переадресация);
// 0 — покупатель и есть клиент заказа. Name — имя из базы, присланное не используется.
type HandoverBuyer struct {
	ClientID      int64  `json:"clientId"`
	Name          string `json:"name"`
	Bin           string `json:"bin"`
	OrderClientID int64  `json:"orderClientId,omitempty"`
}

// group — клиент заказа, чьи строки уходят покупателю.
func (b HandoverBuyer) group() int64 { return cmp.Or(b.OrderClientID, b.ClientID) }

// redirect — переадресация акта: клиент заказа → покупатель; все — своим клиентам или акта нет (nil) — пусто.
// OrderClientID самого покупателя — не переадресация: validate его обнуляет, а повтор запроса сверяется до неё.
func (d *HandoverDetails) redirect() map[int64]int64 {
	redirect := map[int64]int64{}
	if d == nil {
		return redirect
	}
	for _, buyer := range d.Buyers {
		if buyer.OrderClientID != 0 && buyer.OrderClientID != buyer.ClientID {
			redirect[buyer.OrderClientID] = buyer.ClientID
		}
	}
	return redirect
}

// handoverOperations — допустимые типы операции акта.
var handoverOperations = []string{"Реализация"}

// binRe — ИИН или БИН.
var binRe = regexp.MustCompile(`^\d{12}$`)

// validate обрезает пробелы во всех строках данных и проверяет их; buyers — ровно по одному на каждого клиента заказов
// clients (group), порядок — по нему же, имена — из базы. Покупатель — не клиент заказа — должен быть среди действующих
// клиентов active (может ли он войти, проверяет запись: ErrMarkingRecipientGone), это смотрится после сверки с clients;
// OrderClientID самого покупателя — не переадресация, обнуляется. ИИН/БИН одного покупателя — один. Поле ошибки — путь в
// JSON запроса: details.sellerBin, details.buyers.0.bin (номер — как в запросе).
func (d *HandoverDetails) validate(clients []repository.MarkingOrderClient, active []repository.MarkingClient) error {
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
		name, ok := names[buyer.group()]
		if !ok {
			return changed
		}
		delete(names, buyer.group())
		buyer.Name, buyer.Bin = name, clean(buyer.Bin)
		if buyer.OrderClientID == buyer.ClientID {
			buyer.OrderClientID = 0
		}
	}
	if len(names) > 0 {
		return changed
	}
	bins := make(map[int64]string, len(d.Buyers))
	for i := range d.Buyers {
		buyer := &d.Buyers[i]
		if buyer.OrderClientID != 0 {
			found := slices.IndexFunc(active, func(client repository.MarkingClient) bool { return client.ID == buyer.ClientID })
			if found < 0 {
				return fail(fmt.Sprintf("buyers.%d.clientId", i), "Выберите действующего клиента")
			}
			buyer.Name = active[found].Name
		}
		if !binRe.MatchString(buyer.Bin) {
			return fail(fmt.Sprintf("buyers.%d.bin", i), "ИИН/БИН покупателя — 12 цифр")
		}
		if bin, ok := bins[buyer.ClientID]; ok && bin != buyer.Bin {
			return fail(fmt.Sprintf("buyers.%d.bin", i), "У одного покупателя ИИН/БИН должен быть один")
		}
		bins[buyer.ClientID] = buyer.Bin
	}
	if d.Buyers == nil {
		d.Buyers = []HandoverBuyer{} // клиентов нет — в JSON [], а не null
	}
	slices.SortFunc(d.Buyers, func(a, b HandoverBuyer) int { return cmp.Compare(a.group(), b.group()) })
	return nil
}
