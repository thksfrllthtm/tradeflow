package tnvedagent

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/directory"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
)

// localBeer — строки перечня маркировки (приказ № 199-НҚ, фрагмент) с кодом безалкогольного пива как совпадения
// локальной базы на 09.11.2026 и текст акта.
func localBeer(t *testing.T) ([]legalacts.Match, map[int64]string) {
	t.Helper()
	content, err := os.ReadFile("../legalacts/testdata/marking_G26TI000199_fragment.html")
	if err != nil {
		t.Fatal(err)
	}
	items, _ := legalacts.Parse(content, legalacts.ParseOptions{MeasureType: "marking"})
	var matches []legalacts.Match
	for index, item := range items {
		if item.CodePrefix != "2202910000" {
			continue
		}
		row := repository.LocalMeasure{RegistryID: "kz-marking-199", AdiletCode: "G26TI000199", MeasureType: "marking",
			ActTitle:     "Приказ МТИ РК от 26.05.2026 № 199-НҚ — перечень товаров, подлежащих маркировке",
			OfficialName: "Приказ Министра торговли и интеграции Республики Казахстан от 26 мая 2026 года № 199-НҚ."}
		from := item.ValidFrom
		row.ID, row.RevisionID, row.CodePrefix, row.ItemText, row.RequiredDoc, row.SourceQuote, row.ValidFrom =
			int64(index+1), 1, item.CodePrefix, item.Text, item.RequiredDoc, item.Quote, &from
		status := legalacts.StatusActive
		if from.After(time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC)) {
			status = legalacts.StatusUpcoming
		}
		matches = append(matches, legalacts.Match{LocalMeasure: row, Status: status})
	}
	if len(matches) != 3 {
		t.Fatalf("строк пива: %d", len(matches))
	}
	return matches, map[int64]string{1: legalacts.PlainText(content)}
}

// Задание по акту локальной базы: позиции с цитатами и сроками, адрес adilet, текст акта из базы.
func TestLocalTasks(t *testing.T) {
	matches, texts := localBeer(t)
	acts := localTasks(matches, texts)
	if len(acts) != 1 {
		t.Fatalf("актов: %d", len(acts))
	}
	task := acts[0].task
	if !task.local || task.url != "https://adilet.zan.kz/rus/docs/G26TI000199" || task.label != "№199" || len(task.positions) != 3 ||
		!strings.Contains(task.body, "маркировка") || acts[0].page.Text == "" {
		t.Fatalf("task: %+v", task)
	}
	cans := task.positions[2]
	if cans.codes != "2202 91 000 0" || !strings.Contains(cans.product, "разлитых в банки") || cans.note != "вступает с 01.01.2027 — пока не действует" ||
		cans.quote == "" || cans.kind != documentKindOther || cans.partial {
		t.Fatalf("банки: %+v", cans)
	}
	if got := formatCodePrefix("851762"); got != "8517 62" {
		t.Errorf("formatCodePrefix: %s", got)
	}
}

// TNVED_DOCUMENTS_SOURCE=local: справка tnved.info и общая база не открываются, акт читается из базы, под-агент
// видит позиции с цитатами, finish с цитатой из локального текста принимается.
func TestDocumentsRunLocal(t *testing.T) {
	matches, texts := localBeer(t)
	basis := "разлитых в кеги, произведенных с 1 февраля 2026 года, — с 1 февраля 2026 года"
	model := &actModel{scripts: map[string][]agentReply{
		"№ 199-НҚ": {
			{ToolCalls: []agentToolCall{call("s1", "search_in_document", map[string]string{"url": "https://adilet.zan.kz/rus/docs/G26TI000199", "query": "безалкогольное пиво"})}},
			{ToolCalls: []agentToolCall{call("f", "finish", map[string]any{
				"description": "Нужна маркировка пива в кегах и бутылках; в банках — с 01.01.2027.",
				"documents": []map[string]string{{
					"kind": "other", "measure": "Маркировка средствами идентификации (приказ МТИ РК № 199-НҚ)", "act": "Приказ МТИ РК № 199-НҚ",
					"url": "https://adilet.zan.kz/rus/docs/G26TI000199", "requirement": "Пиво в кегах — с 01.02.2026, в бутылках — с 01.09.2026, в банках — с 01.01.2027.",
					"applies": "yes", "basis": basis,
				}},
			})}},
		},
	}}
	data := &fakeAgentData{}
	run, events, _ := newDocumentsRun(model, data)
	run.code, run.product = "2202910000", "Пиво безалкогольное в бутылках"
	run.local = func(context.Context, string, string) ([]localAct, error) { return localTasks(matches, texts), nil }
	outcome := run.execute(context.Background())
	if outcome.err != nil || outcome.result == nil || outcome.partial {
		t.Fatalf("outcome %+v %v", outcome, outcome.err)
	}
	message, _ := model.seen["№ 199-НҚ"][1].Content.(string)
	if !strings.Contains(message, "из локальной базы нормативных актов") || !strings.Contains(message, `"quote":`) || !strings.Contains(message, "вступает с 01.01.2027") ||
		strings.Contains(message, "справки tnved.info:") {
		t.Fatalf("task message: %s", message)
	}
	search := toolContent(t, model.seen["№ 199-НҚ"], "s1")
	if fragments, _ := search["fragments"].([]any); len(fragments) == 0 || !strings.Contains(fragments[0].(string), "безалкогольное пиво") {
		t.Fatalf("поиск по тексту из базы: %v", search)
	}
	first := (*events)[0].content.(agentToolEvent)
	if first.Label != "Локальная база актов" || first.Detail != "позиций с кодом 3 в 1 актах" {
		t.Fatalf("first event: %+v", first)
	}
	for _, event := range *events {
		if tool, ok := event.content.(agentToolEvent); ok && (strings.HasPrefix(tool.Label, "Справка по товару") || tool.Label == "Перечни общей базы") {
			t.Fatalf("справка или общая база в локальном режиме: %+v", tool)
		}
	}
	for _, opened := range data.webOpened {
		if strings.Contains(opened, "G26TI000199") {
			t.Fatalf("акт открыт из сети: %v", data.webOpened)
		}
	}
	marking := outcome.result.Documents[0]
	if marking.Applies != "yes" || marking.Basis != basis || marking.URL != "https://adilet.zan.kz/rus/docs/G26TI000199" {
		t.Fatalf("marking: %+v", marking)
	}
}

// Акт со слабыми позициями («из», группа, глубже кода, старый код) — не больше «возможно»; Контрольный список
// специфических товаров — только предупреждение; акт с точной позицией не трогается.
func TestCapLocal(t *testing.T) {
	answer := func() *AgentResult {
		return &AgentResult{Documents: []AgentDocument{{Measure: "СС", Applies: "yes", Requirement: "Сертификат."}, {Measure: "ДС", Applies: "no"}}}
	}
	weak := answer()
	capLocal(documentsTask{local: true, weak: true}, weak)
	if weak.Documents[0].Applies != "maybe" || !strings.HasPrefix(weak.Documents[0].Requirement, "Код попадает в перечень только позицией «из …»") || weak.Documents[1].Applies != "no" {
		t.Errorf("weak: %+v", weak.Documents)
	}
	warning := answer()
	capLocal(documentsTask{local: true, warningOnly: true}, warning)
	if warning.Documents[0].Applies != "maybe" || !strings.HasPrefix(warning.Documents[0].Requirement, "Предупреждение: коды ТН ВЭД в Контрольном списке рекомендательные") {
		t.Errorf("warning: %+v", warning.Documents)
	}
	for _, task := range []documentsTask{{local: true}, {weak: true}} {
		strong := answer()
		capLocal(task, strong)
		if strong.Documents[0].Applies != "yes" {
			t.Errorf("%+v: точная позиция или справка tnved не ограничиваются", task)
		}
	}
	// Позиции пива — точный код: акт не слабый; строка из прошлой редакции ТН ВЭД — слабая.
	matches, texts := localBeer(t)
	if acts := localTasks(matches, texts); acts[0].task.weak || acts[0].task.warningOnly {
		t.Errorf("пиво: %+v", acts[0].task)
	}
	matches[0].NeedsReview, matches[0].MeasureType = true, "specific_goods"
	if position := localPosition(matches[0], directory.WebLink{}); !position.partial {
		t.Error("код прошлой редакции — слабая позиция")
	}
}

// Товарная позиция из 4 знаков без «из» (фитоконтроль «0808», маркировка «6403») — точная; группа из 2 знаков
// и «из …» — слабые.
func TestLocalPositionStrength(t *testing.T) {
	matches, _ := localBeer(t)
	match := matches[0]
	for prefix, weak := range map[string]bool{"0808": false, "6403": false, "08": true, "080810": false} {
		match.CodePrefix, match.IsPartial = prefix, false
		if got := localPosition(match, directory.WebLink{}).partial; got != weak {
			t.Errorf("%s: partial %v, want %v", prefix, got, weak)
		}
	}
	match.CodePrefix, match.IsPartial = "0808", true
	if !localPosition(match, directory.WebLink{}).partial {
		t.Error("«из 0808» — слабая позиция")
	}
}

// Регламент без таможенного перечня: «нужно» становится «для рынка» с пояснением, «не относится» не трогается.
func TestCapLocalMarket(t *testing.T) {
	result := &AgentResult{Documents: []AgentDocument{{Kind: "dc", Measure: "ДС ТР ТС 021", Applies: "yes", Requirement: "Пищевая продукция."}, {Kind: "sgr", Measure: "СГР", Applies: "no"}}}
	capLocal(documentsTask{local: true, market: true}, result)
	if result.Documents[0].Applies != "market" || !strings.HasPrefix(result.Documents[0].Requirement, "Нужно для обращения на рынке — при таможенном оформлении не подтверждается") || result.Documents[1].Applies != "no" {
		t.Errorf("market: %+v", result.Documents)
	}
}
