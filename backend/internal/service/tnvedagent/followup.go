package tnvedagent

// Ответ на уточнение в справочнике (инструмент answer): код не меняется — модель отвечает на сам вопрос, а
// коды и наименования прежнего ответа оставляет программа. Вопрос о документах или наименовании — решение по
// каждой мере из ответа «Документы для ввоза» (по её номеру), чтобы в чате был список, а не абзац текста.
// Меняется код или товар — модель зовёт finish, как при первом вопросе.

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// followUpPrefix — начало сообщения с уточнением: по нему ход считается уточнением (есть инструмент answer).
const followUpPrefix = "Уточняющий вопрос сотрудника по твоему ответу"

// AgentFollowUp — ответ на уточнение без смены кода; сам ответ — в Description итога.
type AgentFollowUp struct {
	// DocumentsCode — по какому коду был ответ «Документы для ввоза», на меры которого ссылается Documents.
	DocumentsCode string `json:"documentsCode,omitempty"`
	// Documents — меры того ответа с решением при условиях из вопроса: Applies и Requirement (почему) — от
	// модели, название, вид и акт — из сохранённого ответа.
	Documents []AgentDocument `json:"documents,omitempty"`
	// Name — наименование для декларации, которое агент рекомендует с учётом ответа ("" — вопрос не о нём).
	Name string `json:"name,omitempty"`
}

func answerTool() agentTool {
	return tool("answer", "Ответ на уточняющий вопрос, когда код остаётся прежним: коды и наименования прежнего ответа программа оставит сама. Вызывается один раз в конце. Если из уточнения следует другой код — finish.", objectSchema(map[string]any{
		"text": stringProperty("1–3 предложения, первая фраза — законченный прямой ответ на вопрос. Если заполнен documents — только общий вывод: решения по мерам не повторяй, номера мер не называй"),
		"documents": map[string]any{"type": "array", "description": "Только когда вопрос о документах или наименовании и в переписке есть ответ «Документы для ввоза» по текущему коду: решение по каждой его мере «нужно» и «возможно». Иначе пусто", "items": objectSchema(map[string]any{
			"n":       map[string]any{"type": "integer", "description": "Номер меры в последнем ответе «Документы для ввоза»"},
			"applies": map[string]any{"type": "string", "enum": []string{"yes", "maybe", "no"}, "description": "По известному о товаре, а не по словам в наименовании: yes — нужна; no — не нужна; maybe — отпадает при признаке из вопроса, который возможен, но не подтверждён"},
			"reason":  stringProperty("Почему, одна фраза без номеров мер; у maybe — при каком реальном признаке товара мера не нужна и чем это подтвердить"),
		}, "n", "applies", "reason")},
		"name": stringProperty("Наименование для декларации, которое рекомендуешь, если вопрос о наименовании или формулировке: согласовано с documents, без неподтверждённых признаков; иначе пусто"),
	}, "text"))
}

// followUpContext — прежний ответ о коде и последний ответ «Документы для ввоза» среди итогов ленты
// (nil — такого не было). «Подобрать заново» прежний ответ не сбрасывает: на таком ходе answer не выдаётся.
// Решения мер в documents — последние, которые видел сотрудник: на ответ «Документы для ввоза» накладываются
// решения из ответов на прежние уточнения, чтобы «что изменилось» считалось от последнего ответа в чате.
func followUpContext(results []json.RawMessage) (previous, documents *AgentResult) {
	for _, content := range results {
		var result AgentResult
		if json.Unmarshal(content, &result) != nil {
			continue
		}
		switch {
		case result.DocumentsCode != "":
			documents = &result
		case len(result.Candidates) > 0:
			if followUp := result.FollowUp; followUp != nil && documents != nil && followUp.DocumentsCode == documents.DocumentsCode {
				for _, decided := range followUp.Documents {
					for index, document := range documents.Documents {
						if document.Kind == decided.Kind && document.Measure == decided.Measure && document.Act == decided.Act {
							documents.Documents[index].Applies = decided.Applies
						}
					}
				}
			}
			previous = &result
		}
	}
	return previous, documents
}

// setFollowUp — ход-уточнение: прежний ответ и ответ по документам кладутся в toolbox, и answer принимается.
// На другом ходе или без прежнего ответа о коде answer отклоняется (модель отвечает через finish). Сам
// инструмент есть в списке справочника всегда (agentTools): список инструментов стоит в начале запроса, и его
// смена между ходами сбрасывала бы кэш всей переписки.
func setFollowUp(toolbox *agentToolbox, transcript []map[string]any, results []json.RawMessage) {
	if !strings.HasPrefix(lastUserMessage(transcript), followUpPrefix) {
		return
	}
	toolbox.previous, toolbox.documentsAnswer = followUpContext(results)
	if toolbox.previous == nil {
		return
	}
	// Ответ по документам годится только для кода, который остаётся в ответе: после смены кода меры прежнего
	// кода в ответ на уточнение не попадают.
	if documents := toolbox.documentsAnswer; documents != nil && !hasCandidate(toolbox.previous, documents.DocumentsCode) {
		toolbox.documentsAnswer = nil
	}
}

// hasCandidate — код есть среди подходящих и возможных кодов ответа.
func hasCandidate(result *AgentResult, code string) bool {
	for _, candidate := range result.Candidates {
		if candidate.Code == code && candidate.Verdict != "no" {
			return true
		}
	}
	return false
}

// unchangedMeasure — причина у меры, которую модель в ответе на уточнение пропустила: остаётся последнее
// решение из чата, чтобы список был полным.
const unchangedMeasure = "Решение прежнее."

// sessionResults — содержимое итогов (result) из ленты чата сессии.
func (s *TNVEDAgentService) sessionResults(ctx context.Context, sessionID int64) []json.RawMessage {
	rows, _ := s.repository.AgentMessagesAfter(ctx, sessionID, 0)
	results := []json.RawMessage{}
	for _, row := range rows {
		if row.Kind == "result" {
			results = append(results, json.RawMessage(row.Content))
		}
	}
	return results
}

// answer проверяет ответ на уточнение. problem — что исправить; итог без problem принимается.
func (t *agentToolbox) answer(arguments string) (*AgentResult, string) {
	var args struct {
		Text      string `json:"text"`
		Documents []struct {
			N       int    `json:"n"`
			Applies string `json:"applies"`
			Reason  string `json:"reason"`
		} `json:"documents"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal([]byte(arguments), &args); err != nil {
		return nil, "Аргументы answer — не JSON по схеме"
	}
	if t.previous == nil {
		return nil, "answer — только для ответа на уточнение после ответа о коде: сейчас ответь вызовом finish."
	}
	text := service.TruncateRunes(strings.TrimSpace(args.Text), 1000)
	if text == "" {
		return nil, "Ответ пустой: в text — прямой ответ на вопрос сотрудника."
	}
	result := *t.previous
	result.Description, result.Notes = text, ""
	result.DroppedCodes, result.QuotesRemoved, result.Sources = []string{}, 0, nil
	followUp := &AgentFollowUp{Name: declarationName(args.Name)}
	result.FollowUp = followUp
	if t.documentsAnswer == nil {
		return &result, ""
	}
	// Решение меры при условиях уточнения; Was — прежнее решение, если оно изменилось.
	measure := func(document AgentDocument, applies, reason string) AgentDocument {
		item := AgentDocument{Kind: document.Kind, UtilFee: document.UtilFee, Measure: document.Measure, Act: document.Act, URL: document.URL, Applies: applies, Requirement: reason}
		if applies != document.Applies {
			item.Was = document.Applies
		}
		return item
	}
	used := map[int]bool{}
	list := []AgentDocument{}
	for _, item := range args.Documents {
		if item.N < 1 || item.N > len(t.documentsAnswer.Documents) || used[item.N] {
			continue
		}
		used[item.N] = true
		document := t.documentsAnswer.Documents[item.N-1]
		// Условный выпуск считает программа по решениям о СС и ДС (ниже).
		if document.Kind == documentKindConditional {
			continue
		}
		applies := item.Applies
		if applies != "yes" && applies != "maybe" && applies != "no" {
			applies = "maybe"
		}
		list = append(list, measure(document, applies, service.TruncateRunes(strings.TrimSpace(item.Reason), 400)))
	}
	problems := []string{}
	if words := len(strings.Fields(text)); words > answerMaxWords {
		problems = append(problems, fmt.Sprintf("Ответ длинный (%d слов): сократи text до 1–3 коротких предложений, не больше 45 слов — только прямой ответ; решения и условия по мерам остаются в documents.", words))
	}
	if len(list) > 0 {
		// Список полный: пропущенные меры «нужно» и «возможно» — с прежним решением (модели — замечание и одна
		// попытка исправить), условный выпуск — заново по решениям о СС и ДС.
		missing := []string{}
		var conditional *AgentDocument
		for index, document := range t.documentsAnswer.Documents {
			switch {
			case document.Kind == documentKindConditional:
				conditional = &t.documentsAnswer.Documents[index]
			case !used[index+1] && (document.Applies == "yes" || document.Applies == "maybe"):
				missing = append(missing, strconv.Itoa(index+1))
				list = append(list, measure(document, document.Applies, unchangedMeasure))
			}
		}
		if conditional != nil {
			recounted := conditionalDocument(list, "")
			if recounted.Applies != conditional.Applies {
				recounted.Was = conditional.Applies
			}
			list = append(list, recounted)
		}
		if len(missing) > 0 {
			problems = append(problems, "В documents нет решения по мерам № "+strings.Join(missing, ", ")+": дай applies и reason по каждой мере «нужно» и «возможно» из ответа «Документы для ввоза» (мера, которой уточнение не касается, — с прежним решением).")
		}
		// В чат идут меры, решение по которым уточнение изменило, и рядом — оставшиеся «нужно» и «возможно».
		// Ничего не изменилось — список не нужен: ответ уже в тексте.
		changed := false
		for _, item := range list {
			changed = changed || item.Was != ""
			if item.Was != "" || item.Applies != "no" {
				followUp.Documents = append(followUp.Documents, item)
			}
		}
		if changed {
			followUp.DocumentsCode = t.documentsAnswer.DocumentsCode
		} else {
			followUp.Documents = nil
		}
	}
	if len(problems) > 0 {
		return &result, strings.Join(problems, " ") + " Вызови answer снова."
	}
	return &result, ""
}

// answerMaxWords — длина текста ответа на уточнение, после которой модели даётся попытка сократить его.
const answerMaxWords = 60
