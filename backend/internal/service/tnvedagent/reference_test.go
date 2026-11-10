package tnvedagent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// Справочник: в итоге два варианта наименования (краткое и подробное) по правилу компании.
func TestReferenceModeHasTwoDeclarationNames(t *testing.T) {
	finishSchema := func(reference bool) string {
		for _, tool := range agentTools(reference) {
			if tool.Function.Name == "finish" {
				data, _ := json.Marshal(tool.Function.Parameters)
				return string(data)
			}
		}
		t.Fatal("finish tool missing")
		return ""
	}
	// Изменено: справочник тоже предлагает наименование — два варианта, краткое и подробное; в подборе для
	// строки сметы — одно.
	if !strings.Contains(finishSchema(false), `"name"`) || strings.Contains(finishSchema(false), `"nameFull"`) || !strings.Contains(finishSchema(true), `"nameFull"`) {
		t.Fatal("наименование: в строке сметы — одно, в справочнике — краткое и подробное")
	}
	prompt := tnvedReferencePrompt("Правило компании: образцы.")
	if !strings.Contains(prompt, "Правило наименования:\nПравило компании: образцы.") || strings.Contains(prompt, "{naming_rule}") || !strings.Contains(prompt, "nameFull — подробное") || !strings.Contains(prompt, "быстрый справочник") {
		t.Fatal("справочнику — правило наименования и два варианта")
	}
	// Объяснение — по шаблону «Код X, потому что …; если бы … — код Y», соседи — с условием «Этот код, если …».
	if !strings.Contains(prompt, "«Если бы [противоположный признак] — был бы код Y.»") || !strings.Contains(prompt, "«Этот код, если …»") {
		t.Fatal("справочнику — шаблон объяснения выбора")
	}
	toolbox := newAgentToolbox(&fakeAgentData{})
	result, problem, _ := toolbox.finish(context.Background(), `{"description":"Перчатки","name":"Перчатки трикотажные","nameFull":"Перчатки трикотажные покрытые резиной / 手套","confidence":"high","candidates":[{"code":"6116102000","verdict":"fits","reason":"Да."}]}`)
	if problem != "" || result.Name != "Перчатки трикотажные" || result.NameFull != "Перчатки трикотажные покрытые резиной" {
		t.Fatalf("наименования в итоге: %+v %s", result, problem)
	}
	message := initialReferenceMessage("лопата штыковая", 1, nil)
	text := message["content"].([]map[string]any)[0]["text"].(string)
	if !strings.Contains(text, "лопата штыковая") || !strings.Contains(text, "Фото товара прилагается") || len(message["content"].([]map[string]any)) != 2 {
		t.Fatalf("первое сообщение: %v", message)
	}
	if referenceTitle("  ") != "Фото товара" || referenceTitle("Перчатки   трикотажные") != "Перчатки трикотажные" {
		t.Fatal("заголовок вопроса")
	}
	if resultTitle(result) != "Перчатки трикотажные" || resultTitle(&AgentResult{Name: "  "}) != "" {
		t.Fatal("заголовок по ответу — краткое наименование агента")
	}
}

// Уточнение в справочнике: вопрос сотрудника передаётся модели, прежний ответ не пересказывается.
func TestReferenceFollowUpAnswersTheQuestion(t *testing.T) {
	prompt := referenceFollowUp("Какие документы нужны?")
	// Признак, которого не видно (назначение и т.п.), остаётся условием — модель не решает за декларанта.
	for _, want := range []string{"«Какие документы нужны?»", "Не пересказывай", "answer — код остаётся прежним", "finish — только если", "«Документы для ввоза»",
		"не утверждай, есть он или нет", "подтверждено документами поставщика", "формулировка в декларации меру не снимает", "по памяти не называй", "не больше 45 слов"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("follow-up prompt has no %q", want)
		}
	}
	if !strings.HasPrefix(prompt, followUpPrefix) {
		t.Error("follow-up prompt does not start with followUpPrefix: the answer tool would not be offered")
	}
	if !strings.Contains(tnvedReferencePrompt(""), "Уточняющие вопросы после ответа") {
		t.Error("reference prompt has no follow-up rule")
	}
}

// Ответ на уточнение (answer): коды и наименования — из прежнего ответа, меры — по номерам из ответа
// «Документы для ввоза» (название, вид и акт — оттуда, решение и причина — от модели); чужие номера и условный
// выпуск убираются. На ходе без уточнения или без прежнего ответа инструмента нет.
func TestAnswerKeepsCodesAndResolvesMeasures(t *testing.T) {
	previous, _ := json.Marshal(AgentResult{Description: "Поднос.", Name: "Поднос пластмассовый", Candidates: []AgentCandidate{{Code: "3924900009", Verdict: "fits"}}})
	documents, _ := json.Marshal(AgentResult{DocumentsCode: "3924900009", Documents: []AgentDocument{
		{Kind: "sgr", Measure: "СГР", Act: "Решение КТС № 299", URL: "https://example.org/299", Applies: "maybe", Basis: "цитата"},
		{Kind: "conditional", Measure: "Условный выпуск", Applies: "yes"},
		{Kind: "cc", Measure: "Сертификат ТР ТС 007/2011", Applies: "maybe"},
	}})
	followUp := []map[string]any{{"role": "user", "content": referenceFollowUp("а если для взрослых?")}}
	toolbox := newAgentToolbox(&fakeAgentData{})
	// Инструмент в списке справочника всегда и на одном месте (кэш запроса), а принимается только на уточнении.
	if names := toolNames(agentTools(true)); !strings.HasSuffix(names, ",answer") || strings.Contains(toolNames(agentTools(false)), "answer") {
		t.Fatalf("answer — последним в справочнике и только в нём: %s", names)
	}
	if setFollowUp(toolbox, []map[string]any{{"role": "user", "content": rerunPrompt}}, []json.RawMessage{previous}); toolbox.previous != nil {
		t.Fatal("«подобрать заново» — не уточнение")
	}
	if _, problem := toolbox.answer(`{"text":"Пошлина 5%."}`); !strings.Contains(problem, "finish") {
		t.Fatalf("вне уточнения answer отклоняется: %q", problem)
	}
	if setFollowUp(toolbox, followUp, []json.RawMessage{documents}); toolbox.previous != nil {
		t.Fatal("без прежнего ответа о коде answer не принимается")
	}
	if setFollowUp(toolbox, followUp, []json.RawMessage{previous, documents}); toolbox.previous == nil {
		t.Fatal("на уточнении answer принимается")
	}
	if _, problem := toolbox.answer(`{"text":" "}`); problem == "" {
		t.Fatal("пустой ответ принят")
	}
	result, problem := toolbox.answer(`{"text":"Детские документы не нужны.","name":"поднос для взрослых","documents":[
		{"n":3,"applies":"no","reason":"Товар для взрослых."},{"n":1,"applies":"maybe","reason":"Не нужна, если не для пищи."},
		{"n":2,"applies":"yes","reason":"."},{"n":9,"applies":"yes","reason":"нет такой"},{"n":3,"applies":"yes","reason":"повтор"}]}`)
	if problem != "" || result == nil || result.FollowUp == nil {
		t.Fatalf("ответ не принят: %q %+v", problem, result)
	}
	if result.Description != "Детские документы не нужны." || result.Name != "Поднос пластмассовый" || len(result.Candidates) != 1 || result.Candidates[0].Code != "3924900009" {
		t.Fatalf("коды и наименование — из прежнего ответа: %+v", result)
	}
	got := result.FollowUp
	if got.DocumentsCode != "3924900009" || got.Name == "" || len(got.Documents) != 3 {
		t.Fatalf("меры: %+v", got)
	}
	// Условный выпуск считает программа по новым решениям: сертификат стал не нужен — выпуск не применяется.
	if last := got.Documents[2]; last.Kind != documentKindConditional || last.Applies != "no" || last.Was != "yes" {
		t.Fatalf("условный выпуск: %+v", last)
	}
	// Was — прежнее решение только у мер, которые уточнение изменило.
	if got.Documents[0].Was != "maybe" || got.Documents[1].Was != "" {
		t.Fatalf("что изменилось: %+v", got.Documents)
	}
	// Ни одно решение не изменилось — список в чат не идёт: ответ уже в тексте.
	steady := newAgentToolbox(&fakeAgentData{})
	steady.previous = toolbox.previous
	steady.documentsAnswer = &AgentResult{DocumentsCode: "3924900009", Documents: []AgentDocument{{Kind: "cc", Measure: "Сертификат", Applies: "yes"}, {Kind: "other", Measure: "СИЗ", Applies: "no"}, conditionalDocument([]AgentDocument{{Kind: "cc", Applies: "yes"}}, "")}}
	if same, problem := steady.answer(`{"text":"Сертификат остаётся нужным.","documents":[{"n":1,"applies":"yes","reason":"Название меру не снимает."},{"n":2,"applies":"no","reason":"."}]}`); problem != "" || same.FollowUp.DocumentsCode != "" || len(same.FollowUp.Documents) != 0 {
		t.Fatalf("без изменений: %q %+v", problem, same.FollowUp)
	}
	// Изменилась одна мера — рядом остаются прежние «нужно», а прежние «не нужно» не показываются.
	if one, _ := steady.answer(`{"text":"Зависит от комплекта.","documents":[{"n":1,"applies":"maybe","reason":"Не нужен, если…"},{"n":2,"applies":"no","reason":"."}]}`); len(one.FollowUp.Documents) != 2 || one.FollowUp.Documents[0].Was != "yes" || one.FollowUp.Documents[1].Kind != documentKindConditional {
		t.Fatalf("одна мера: %+v", one.FollowUp.Documents)
	}
	// Длинный текст — модели попытка сократить.
	if _, problem := toolbox.answer(`{"text":"` + strings.Repeat("слово ", answerMaxWords+1) + `"}`); !strings.Contains(problem, "сократи text") {
		t.Fatalf("длинный текст принят: %q", problem)
	}
	// Пропущенная мера «возможно» переносится с прежним решением, а модели — замечание.
	partial, problem := toolbox.answer(`{"text":"Сертификат нужен.","documents":[{"n":3,"applies":"yes","reason":"Детский товар."}]}`)
	if !strings.Contains(problem, "№ 1") || len(partial.FollowUp.Documents) != 3 || partial.FollowUp.Documents[1].Requirement != unchangedMeasure || partial.FollowUp.Documents[2].Applies != "yes" {
		t.Fatalf("неполный список: %q %+v", problem, partial.FollowUp.Documents)
	}
	// Вопрос не о документах: список пустой, пропуски не считаются.
	if rates, problem := toolbox.answer(`{"text":"Пошлина 6,5%."}`); problem != "" || len(rates.FollowUp.Documents) != 0 {
		t.Fatalf("ответ о ставках: %q %+v", problem, rates.FollowUp)
	}
	// Код сменился: меры прежнего кода в ответ не попадают.
	changed, _ := json.Marshal(AgentResult{Name: "Перчатки", Candidates: []AgentCandidate{{Code: "4015190000", Verdict: "fits"}, {Code: "3924900009", Verdict: "no"}}})
	setFollowUp(toolbox, followUp, []json.RawMessage{previous, documents, changed})
	if other, _ := toolbox.answer(`{"text":"Запросите документы заново.","documents":[{"n":1,"applies":"yes","reason":"."}]}`); other.FollowUp.DocumentsCode != "" || len(other.FollowUp.Documents) != 0 {
		t.Fatalf("меры чужого кода: %+v", other.FollowUp)
	}
	if first := got.Documents[0]; first.Measure != "Сертификат ТР ТС 007/2011" || first.Kind != "cc" || first.Applies != "no" || first.Requirement != "Товар для взрослых." {
		t.Fatalf("первая мера: %+v", first)
	}
	if second := got.Documents[1]; second.Act != "Решение КТС № 299" || second.URL == "" || second.Applies != "maybe" || second.Basis != "" {
		t.Fatalf("вторая мера: %+v", second)
	}
}

// Цикл агента принимает answer как итог хода: в ленту идёт result с followUp.
func TestRunnerAcceptsAnswer(t *testing.T) {
	model := &scriptedModel{replies: []agentReply{{ToolCalls: []agentToolCall{call("a1", "answer", map[string]any{"text": "Пошлина 6,5%, НДС 16%."})}}}}
	runner, _ := newTestRunner(model, &fakeAgentData{})
	runner.toolbox.previous = &AgentResult{Name: "Поднос", Candidates: []AgentCandidate{{Code: "3924900009", Verdict: "fits"}}}
	runner.finalize = func(*AgentResult) {
		t.Fatal("знаки ТРОИС на уточнении заново не проверяются")
	}
	outcome := runner.execute(context.Background())
	if outcome.status != "done" || outcome.result == nil || outcome.result.FollowUp == nil || outcome.result.Description != "Пошлина 6,5%, НДС 16%." || outcome.result.Best().Code != "3924900009" {
		t.Fatalf("итог: %+v", outcome)
	}
}

// После «Документов для ввоза» модель видит в переписке все меры с условиями и цитатами, а не только
// резюме: на уточнение «а если написать так» она отвечает по ним, не перечитывая акты.
func TestDocumentsReplyKeepsMeasures(t *testing.T) {
	outcome := agentOutcome{result: &AgentResult{DocumentsCode: "3924900009", Description: "Нужны санконтроль и СГР.", Documents: []AgentDocument{{
		Kind: "sgr", Measure: "Свидетельство о госрегистрации", Act: "Решение КТС № 299", Applies: "maybe",
		Requirement: "Изделие для контакта с пищей", Basis: "изделия, контактирующие с пищевыми продуктами", BasisSource: "Решение КТС № 299",
		NameHint: "Если поднос столовый — «поднос столовый пластмассовый для подачи пищи»: СГР не нужен",
	}}}}
	reply := documentsReply("3924900009", outcome)
	for _, want := range []string{"Нужны санконтроль и СГР.", "\n1. Свидетельство о госрегистрации", "Решение КТС № 299", "Изделие для контакта с пищей", "возможно",
		"«изделия, контактирующие с пищевыми продуктами»", "СГР не нужен"} {
		if !strings.Contains(reply, want) {
			t.Errorf("documents reply has no %q:\n%s", want, reply)
		}
	}
}

// Справочник отвечает сразу: инструмента ask_user у него нет, а попытка спросить возвращается модели
// ошибкой, и подбор продолжается до finish. В подборе для строки сметы вопрос есть.
func TestReferenceModeHasNoAskUser(t *testing.T) {
	if names := toolNames(agentTools(true)); strings.Contains(names, "ask_user") {
		t.Fatalf("в справочнике нет ask_user: %s", names)
	}
	if names := toolNames(agentTools(false)); !strings.Contains(names, "ask_user") {
		t.Fatalf("в подборе по строке ask_user есть: %s", names)
	}
	prompt := tnvedReferencePrompt("")
	if strings.Contains(prompt, "Вопрос сотруднику (ask_user)") || !strings.Contains(prompt, "Сотрудника не спрашивай") {
		t.Fatal("подсказка справочника: без вопросов сотруднику")
	}
	model := &scriptedModel{replies: []agentReply{
		{ToolCalls: []agentToolCall{call("q", "ask_user", map[string]string{"question": "Трикотажные или нетканые?"})}},
		{ToolCalls: []agentToolCall{call("f", "finish", map[string]any{"description": "Салфетки", "name": "Салфетки", "nameFull": "Салфетки из микрофибры", "confidence": "medium",
			"confidenceReason": " Дерево однозначно, но материал полотна не подтверждён ",
			"candidates":       []map[string]string{{"code": "6116102000", "verdict": "fits", "reason": "Да.", "check": "уточнить материал"}}})}},
	}}
	runner, events := newTestRunner(model, &fakeAgentData{})
	runner.tools = agentTools(true)
	runner.toolbox.requireDeclarations = false
	outcome := runner.execute(context.Background())
	if outcome.status != "done" || outcome.result == nil || outcome.result.Candidates[0].Check != "уточнить материал" {
		t.Fatalf("справочник без вопроса доходит до итога: %+v", outcome)
	}
	if outcome.result.Confidence != "medium" || outcome.result.ConfidenceReason != "Дерево однозначно, но материал полотна не подтверждён" {
		t.Fatalf("уверенность с объяснением: %q %q", outcome.result.Confidence, outcome.result.ConfidenceReason)
	}
	for _, event := range *events {
		if event.kind == "question" {
			t.Fatal("вопрос сотруднику в справочнике не показывается")
		}
	}
	found := false
	for _, message := range runner.transcript {
		if content, ok := message["content"].(string); ok && strings.Contains(content, "вопросов сотруднику нет") {
			found = true
		}
	}
	if !found {
		t.Fatal("модели объяснено, что вопросов в справочнике нет")
	}
}

// «Что изменилось» считается от последнего ответа в чате: после уточнения «для взрослых» мера стала «зависит»,
// и на следующее уточнение «для детей» она снова «нужно» — это изменение, а не «без изменений».
func TestFollowUpChangesAreCountedFromLastAnswer(t *testing.T) {
	previous, _ := json.Marshal(AgentResult{Name: "Поднос", Candidates: []AgentCandidate{{Code: "3924100000", Verdict: "fits"}}})
	documents, _ := json.Marshal(AgentResult{DocumentsCode: "3924100000", Documents: []AgentDocument{{Kind: "sgr", Measure: "СГР и декларация ТР ТС 007/2011", Act: "Решение № 28", Applies: "yes"}}})
	followUp := []map[string]any{{"role": "user", "content": referenceFollowUp("а если для детей до 3 лет?")}}
	toolbox := newAgentToolbox(&fakeAgentData{})
	setFollowUp(toolbox, followUp, []json.RawMessage{previous, documents})
	first, _ := toolbox.answer(`{"text":"Зависит от назначения.","documents":[{"n":1,"applies":"maybe","reason":"Не нужна, если не детский."}]}`)
	firstJSON, _ := json.Marshal(first)
	setFollowUp(toolbox, followUp, []json.RawMessage{previous, documents, firstJSON})
	second, _ := toolbox.answer(`{"text":"Для детского подноса нужны.","documents":[{"n":1,"applies":"yes","reason":"Товар для детей до 3 лет."}]}`)
	if got := second.FollowUp.Documents; len(got) != 1 || got[0].Applies != "yes" || got[0].Was != "maybe" {
		t.Fatalf("изменение от последнего ответа: %+v", got)
	}
}
