package marking

// ИИ поверх словаря: что словарь не решил (pending), независимо решают одна или две модели. Ответ принимается,
// если ответили все модели, уверены и согласны; иначе вопрос уходит человеку с их вариантами. Цвет вопросом не бывает, если
// есть хоть один вариант: ставится первый как «похожий цвет». Ключей и HTTP-клиентов здесь нет: модели приходят снаружи.

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ai"
)

// Model — модель ИИ: имя (для «by») и один запрос с ответом в JSON.
type Model interface {
	Name() string
	AskJSON(ctx context.Context, system, user string) (string, error)
}

const (
	// aiBatch — значений в одном запросе: ответ OpenAI-совместимой модели ограничен 1024 токенами.
	aiBatch    = 12
	aiParallel = 4
	aiTimeout  = 90 * time.Second
	// requestTimeout — общий срок одного разбора или проверки целиком (текст, извлечение фото, фото).
	requestTimeout = 120 * time.Second
)

const resolveSystem = `Ты заполняешь карточку обуви для заказа маркировки на сайте. Дано: поле карточки (field), список значений сайта (options) и значения из Excel поставщика (values): id, source — текст из файла, context — другие данные той же строки (name — наименование, gender — пол, color — цвет, upper, lining, sole — материал верха, подкладки, подошвы).
Для каждого значения выбери РОВНО одно значение из options и напиши его точно как в списке. Ничего не выдумывай сверх списка.
Если уверенности нет — поставь "sure": false и дай до трёх вариантов из options в "alternatives", сначала самые вероятные.
Ответ — только JSON без пояснений: {"items":[{"id":1,"value":"…","sure":true,"alternatives":["…"]}]}`

// answer — ответ одной модели по одному значению; value "" — модель выбрала значение не из списка.
type answer struct {
	value        string
	sure         bool
	alternatives []string
}

// Resolve решает pending-значения моделями (каждое значение — каждой моделью) и отдаёт человеку то, что они не
// решили. used — модели, ответившие хотя бы на один запрос; problem — что сломалось у моделей (для пользователя).
// Сбой ИИ не ошибка: нерешённое просто уходит человеку.
func Resolve(ctx context.Context, result *Result, models []Model) (used []string, problem string) {
	used = []string{}
	if len(models) == 0 {
		result.AskPending("ИИ выключен")
		return used, ""
	}
	pending := result.Pending()
	byField := map[string][]int{}
	var fields []string
	for i, p := range pending {
		if _, ok := byField[p.Field]; !ok {
			fields = append(fields, p.Field)
		}
		byField[p.Field] = append(byField[p.Field], i)
	}

	ctx, cancel := context.WithTimeout(ctx, aiTimeout)
	defer cancel()
	answers := make([][]*answer, len(models)) // answers[m][i] — ответ модели m по pending[i]; nil — не ответила
	failures := make([]error, len(models))
	answered := make([]bool, len(models))
	var mu sync.Mutex
	var wait sync.WaitGroup
	for m, model := range models {
		slots := make(chan struct{}, aiParallel) // у каждой модели свои: медленная не занимает слоты быстрой
		answers[m] = make([]*answer, len(pending))
		for _, field := range fields {
			for batch := range slices.Chunk(byField[field], aiBatch) {
				wait.Add(1)
				go func() {
					defer wait.Done()
					slots <- struct{}{}
					defer func() { <-slots }()
					got, err := askModel(ctx, model, field, pending, batch)
					mu.Lock()
					defer mu.Unlock()
					if err != nil {
						if failures[m] == nil {
							failures[m] = err
						}
						return
					}
					answered[m] = true
					for i, a := range got {
						answers[m][i] = a
					}
				}()
			}
		}
	}
	wait.Wait()

	for i, p := range pending {
		var names []string
		var got []*answer
		for m, model := range models {
			if a := answers[m][i]; a != nil {
				names, got = append(names, model.Name()), append(got, a)
			}
		}
		if cell, ok := combine(p.Field, names, got, len(models)); ok {
			result.Apply(p.Field, p.Source, cell)
		}
	}
	result.AskPending("ИИ не ответил")

	var problems []string
	for m, model := range models {
		if answered[m] {
			used = append(used, model.Name())
		}
		if failures[m] != nil {
			problems = append(problems, model.Name()+": "+failureText(failures[m]))
		}
	}
	return used, strings.Join(problems, "; ")
}

// combine — итог по одному значению из ответов моделей (names[k] ответила got[k]; всего спрошено asked моделей);
// false — ответов нет. Принимается, только если ответили все спрошенные модели; цвет без согласия — первый вариант
// с пометкой «похожий цвет» вместо вопроса.
func combine(field string, names []string, got []*answer, asked int) (Cell, bool) {
	if len(got) == 0 {
		return Cell{}, false
	}
	// differ — все модели выбрали значение из списка, но не одно и то же.
	agreed, differ := len(got) == asked, len(got) > 1
	var options []string
	for _, a := range got {
		agreed = agreed && a.sure && a.value == got[0].value
		differ = differ && a.value != ""
		if a.value != "" && !slices.Contains(options, a.value) {
			options = append(options, a.value)
		}
	}
	if agreed {
		return Cell{Value: got[0].value, Status: StatusAI, By: strings.Join(names, ", ")}, true
	}
	differ = differ && len(options) > 1
	for _, a := range got {
		for _, alternative := range a.alternatives {
			if !slices.Contains(options, alternative) {
				options = append(options, alternative)
			}
		}
	}
	note := "ИИ не уверен"
	switch {
	case len(got) < asked:
		note = "ответила только " + strings.Join(names, ", ") + ": второго мнения нет"
	case differ:
		parts := make([]string, len(got))
		for k, a := range got {
			parts[k] = names[k] + " — " + a.value
		}
		note = "модели ответили по-разному: " + strings.Join(parts, ", ")
	}
	if field == "color" && len(options) > 0 {
		return Cell{Value: options[0], Status: StatusAI, By: strings.Join(names, ", "), Note: "похожий цвет; " + note}, true
	}
	return Cell{Status: StatusAsk, Options: options, Note: note}, true
}

// askModel — один запрос модели по пачке значений одного поля; ключ ответа — индекс в pending.
func askModel(ctx context.Context, model Model, field string, pending []Pending, batch []int) (map[int]*answer, error) {
	type value struct {
		ID      int               `json:"id"`
		Source  string            `json:"source"`
		Context map[string]string `json:"context,omitempty"`
	}
	values := make([]value, len(batch))
	for n, i := range batch {
		row := map[string]string{}
		for key, text := range pending[i].Context {
			if text != "" && text != pending[i].Source {
				row[key] = text
			}
		}
		values[n] = value{ID: n + 1, Source: pending[i].Source, Context: row}
	}
	user, err := json.Marshal(map[string]any{"field": lists[field].Title, "options": Options(field), "values": values})
	if err != nil {
		return nil, err
	}
	reply, err := model.AskJSON(ctx, resolveSystem, string(user))
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Items []struct {
			ID           int      `json:"id"`
			Value        string   `json:"value"`
			Sure         bool     `json:"sure"`
			Alternatives []string `json:"alternatives"`
		} `json:"items"`
	}
	if err := decodeReply(reply, &parsed); err != nil {
		return nil, err
	}
	out := map[int]*answer{}
	for _, item := range parsed.Items {
		if item.ID < 1 || item.ID > len(batch) {
			continue
		}
		a := &answer{value: toOption(field, item.Value)}
		a.sure = item.Sure && a.value != ""
		for _, alternative := range item.Alternatives {
			if option := toOption(field, alternative); option != "" && option != a.value && !slices.Contains(a.alternatives, option) && len(a.alternatives) < 3 {
				a.alternatives = append(a.alternatives, option)
			}
		}
		out[batch[item.ID-1]] = a
	}
	return out, nil
}

// decodeReply — JSON-объект из ответа модели. Модель без режима JSON бывает пишет текст или ```json вокруг объекта:
// берём от первой { до последней }.
func decodeReply(reply string, v any) error {
	start, end := strings.Index(reply, "{"), strings.LastIndex(reply, "}")
	if start < 0 || end < start || json.Unmarshal([]byte(reply[start:end+1]), v) != nil {
		return ai.ErrAIBadResponse
	}
	return nil
}

// toOption — значение списка поля, совпадающее с ответом модели без учёта регистра и ё; "" — нет в списке.
func toOption(field, text string) string {
	key := NormKey(text)
	for _, option := range Options(field) {
		if key != "" && NormKey(option) == key {
			return option
		}
	}
	return ""
}

func failureText(err error) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, ai.ErrAITimeout) {
		return "тайм-аут"
	}
	return ai.AIErrorMessage(err)
}
