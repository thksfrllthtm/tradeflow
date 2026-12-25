package tnvedagent

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
)

func modelPairForTest(budget string) ModelPair {
	return ModelPair{
		First:  NewAgentModelClient(AgentModelConfig{Provider: providerAnthropic, APIKey: "a", Model: "claude", Vision: true, Effort: "high"}),
		Second: NewAgentModelClient(AgentModelConfig{APIKey: "b", Model: "deepseek", Effort: "low"}),
		// Уровень размышлений — по роли: основной high, документам max, тени low.
		MainEffort: "high", DocumentsEffort: "max", ShadowEffort: "low",
		Shadow: ShadowSettings{BudgetUSD: decimal.RequireFromString(budget), DailyLimit: 50},
	}
}

func TestModelRoles(t *testing.T) {
	agent := &TNVEDAgentService{}
	agent.SetModels(modelPairForTest("80"))
	if agent.mainModel().Name() != "claude" || agent.currentShadow().Name() != "deepseek" {
		t.Fatalf("по умолчанию: основная %s, тень %v", agent.mainModel().Name(), agent.currentShadow())
	}

	agent.applyRoles(true, true)
	main, shadow := agent.mainModel(), agent.currentShadow().(*AgentModelClient)
	if main.Name() != "deepseek" || main.config.Effort != "high" || main.Vision() {
		t.Fatalf("после смены основная %s effort=%s vision=%v, нужна deepseek high без зрения", main.Name(), main.config.Effort, main.Vision())
	}
	if shadow.Name() != "claude" || shadow.config.Effort != "low" || !shadow.Vision() {
		t.Fatalf("после смены тень %s effort=%s vision=%v, нужна claude low со зрением", shadow.Name(), shadow.config.Effort, shadow.Vision())
	}
	if documents := agent.documentsModelOrDefault(); documents.Name() != "deepseek" || documents.config.Effort != "max" {
		t.Fatalf("документы: %s %s", documents.Name(), documents.config.Effort)
	}
	// Клиенты из пары не меняются: роли — копии с уровнем своей роли.
	if agent.pair.First.config.Effort != "high" || agent.pair.Second.config.Effort != "low" {
		t.Fatalf("пара изменилась: %s %s", agent.pair.First.config.Effort, agent.pair.Second.config.Effort)
	}
	if roles := agent.ModelRoles(); !roles.Swapped || !roles.ShadowEnabled || roles.First != "claude" || roles.Second != "deepseek" {
		t.Fatalf("роли: %+v", roles)
	}

	agent.applyRoles(true, false)
	if agent.currentShadow() != nil || agent.mainModel().Name() != "deepseek" || agent.ModelRoles().ShadowEnabled {
		t.Fatalf("тень выключена, а она %v", agent.currentShadow())
	}
}

func TestModelRolesWithoutShadowBudget(t *testing.T) {
	agent := &TNVEDAgentService{}
	agent.SetModels(modelPairForTest("0"))
	if agent.currentShadow() != nil {
		t.Fatal("без бюджета тени быть не должно")
	}
	// Поменять местами можно и без тени.
	agent.applyRoles(true, true)
	if agent.mainModel().Name() != "deepseek" || agent.currentShadow() != nil {
		t.Fatalf("основная %s, тень %v", agent.mainModel().Name(), agent.currentShadow())
	}
	if err := agent.ChangeModelRoles(context.Background(), false, true, "", "", 1); err == nil {
		t.Fatal("включить тень без бюджета нельзя")
	}
}

func TestModelRolesWithoutSecondModel(t *testing.T) {
	pair := modelPairForTest("80")
	pair.Second = nil
	agent := &TNVEDAgentService{}
	agent.SetModels(pair)
	agent.applyRoles(true, true)
	if agent.mainModel().Name() != "claude" || agent.currentShadow() != nil || agent.ModelRoles().Swapped {
		t.Fatalf("без второй модели: основная %s, тень %v", agent.mainModel().Name(), agent.currentShadow())
	}
	if err := agent.ChangeModelRoles(context.Background(), true, false, "", "", 1); err == nil {
		t.Fatal("поменять местами без второй модели нельзя")
	}
}

// Основная модель — копия клиента: без отдельной модели для фото это всё ещё одна модель.
func TestTwoModelsAfterRoles(t *testing.T) {
	pair := modelPairForTest("80")
	agent := NewTNVEDAgentService(nil, pair.First, nil, nil, AgentSettings{})
	agent.SetModels(pair)
	if agent.twoModels() {
		t.Fatal("одна модель на всё, а twoModels")
	}
	// Поменяли: основная deepseek без зрения, фото описывает claude.
	agent.applyRoles(true, true)
	if !agent.twoModels() || agent.modelName() != "claude + deepseek" {
		t.Fatalf("после смены: twoModels=%v, %s", agent.twoModels(), agent.modelName())
	}
}

// Разговор начала Claude, продолжает DeepSeek: её сохранённые ответы с подписью размышлений не уходят.
func TestWithoutClaudeContent(t *testing.T) {
	messages := []agentMessage{{Role: "assistant", Content: "ок", ClaudeContent: json.RawMessage(`{"content":[]}`)}}
	clean := withoutClaudeContent(messages)
	if clean[0].ClaudeContent != nil || clean[0].Content != "ок" || messages[0].ClaudeContent == nil {
		t.Fatalf("clean=%+v, исходная=%+v", clean[0], messages[0])
	}
}

func TestWorkSeconds(t *testing.T) {
	started := time.Date(2026, 11, 10, 12, 0, 0, 0, time.UTC)
	finished := started.Add(20 * time.Second)
	whole := 95.0
	zero := 0.0
	cases := []struct {
		name  string
		work  *float64
		want  float64
		whole bool
	}{
		{"весь разговор", &whole, 95, true},
		{"подбор до учёта", nil, 20, false},
		{"первый ход ещё идёт", &zero, 20, false},
	}
	for _, c := range cases {
		got, isWhole := workSeconds(c.work, &started, &finished)
		if got == nil || *got != c.want || isWhole != c.whole {
			t.Fatalf("%s: %v %v", c.name, got, isWhole)
		}
	}
}

// Haiku: ввод больше 100 000 токенов — все цены ×5.
func TestHaikuLongPromptCost(t *testing.T) {
	slot := NewAgentModelClient(AgentModelConfig{Provider: providerAnthropic, APIKey: "a", Model: "claude-sonnet-5-6", Vision: true})
	haiku := slot.WithModel("claude-haiku-5-5")
	// 100 000 ввода (из них 20 000 из кэша) и 10 000 вывода: 80 000×0.10 + 20 000×0.01 + 10 000×0.50 = 13 200 / 1M.
	if got := haiku.Cost(agentUsage{PromptTokens: 100_000, CachedTokens: 20_000, CompletionTokens: 10_000}); !got.Equal(decimal.RequireFromString("0.0132")) {
		t.Fatalf("100 000 токенов: %s, нужно 0.0132", got)
	}
	// 100 001 ввода: 80 001×0.50 + 20 000×0.05 + 10 000×2.50 = 66 000.5 / 1M.
	if got := haiku.Cost(agentUsage{PromptTokens: 100_001, CachedTokens: 20_000, CompletionTokens: 10_000}); !got.Equal(decimal.RequireFromString("0.0660005")) {
		t.Fatalf("100 001 токен: %s, нужно 0.0660005", got)
	}
	// Haiku из окружения (не выбранная в слоте) считается так же.
	env := NewAgentModelClient(AgentModelConfig{Provider: providerAnthropic, APIKey: "a", Model: "claude-haiku-5-5",
		PriceInput: decimal.RequireFromString("0.10"), PriceCached: decimal.RequireFromString("0.01"), PriceOutput: decimal.RequireFromString("0.50")})
	if got := env.Cost(agentUsage{PromptTokens: 100_001, CachedTokens: 20_000, CompletionTokens: 10_000}); !got.Equal(decimal.RequireFromString("0.0660005")) {
		t.Fatalf("Haiku из окружения, 100 001 токен: %s, нужно 0.0660005", got)
	}
	// Смена на модель без наценки её снимает.
	if got := env.WithModel("claude-sonnet-5-6").Cost(agentUsage{PromptTokens: 100_001, CompletionTokens: 10_000}); !got.Equal(decimal.RequireFromString("0.300002")) {
		t.Fatalf("Sonnet после Haiku, 100 001 токен: %s, нужно 0.300002", got)
	}
}

func modelSlotsForTest() ModelPair {
	return ModelPair{
		First: NewAgentModelClient(AgentModelConfig{APIKey: "d", Model: "deepseek-v4-pro", Vision: false,
			PriceInput: decimal.RequireFromString("9"), PriceCached: decimal.RequireFromString("9"), PriceOutput: decimal.RequireFromString("9")}),
		Second: NewAgentModelClient(AgentModelConfig{Provider: providerAnthropic, APIKey: "a", Model: "claude-sonnet-5-6", Vision: true,
			PriceInput: decimal.RequireFromString("2"), PriceCached: decimal.RequireFromString("0.10"), PriceOutput: decimal.RequireFromString("10")}),
		MainEffort: "high", ShadowEffort: "low",
		Shadow: ShadowSettings{BudgetUSD: decimal.RequireFromString("80")},
	}
}

func TestChangeSlotModelOutsideList(t *testing.T) {
	agent := &TNVEDAgentService{}
	agent.SetModels(modelSlotsForTest())
	err := agent.ChangeModelRoles(context.Background(), false, true, "claude-opus-5-6", "", 1)
	if validation, ok := err.(*service.ValidationError); !ok || validation.Field != "firstModel" {
		t.Fatalf("opus в слоте DeepSeek: %v", err)
	}
	err = agent.ChangeModelRoles(context.Background(), false, true, "", "deepseek-flash", 1)
	if validation, ok := err.(*service.ValidationError); !ok || validation.Field != "secondModel" {
		t.Fatalf("flash в слоте Claude: %v", err)
	}
}

func TestSlotModels(t *testing.T) {
	agent := &TNVEDAgentService{}
	agent.SetModels(modelSlotsForTest())
	usage := agentUsage{PromptTokens: 100_000}
	if roles := agent.ModelRoles(); roles.First != "deepseek-v4-pro" || roles.Second != "claude-sonnet-5-6" ||
		len(roles.FirstModels) != 2 || len(roles.SecondModels) != 3 {
		t.Fatalf("из окружения: %+v", roles)
	}
	// Модель из окружения — цены из окружения.
	if got := agent.mainModel().Cost(usage); !got.Equal(decimal.RequireFromString("0.9")) {
		t.Fatalf("цена модели из окружения: %s", got)
	}

	agent.setSlotModels("deepseek-flash", "claude-haiku-5-5")
	agent.applyRoles(false, true)
	main, shadow := agent.mainModel(), agent.currentShadow()
	if main.Name() != "deepseek-flash" || !main.Cost(usage).Equal(decimal.RequireFromString("0.03")) || main.Vision() || main.config.Effort != "high" {
		t.Fatalf("основная: %s %s vision=%v effort=%s", main.Name(), main.Cost(usage), main.Vision(), main.config.Effort)
	}
	if shadow.Name() != "claude-haiku-5-5" || !shadow.Cost(usage).Equal(decimal.RequireFromString("0.01")) || !shadow.Vision() {
		t.Fatalf("тень: %s %s vision=%v", shadow.Name(), shadow.Cost(usage), shadow.Vision())
	}
	if roles := agent.ModelRoles(); roles.First != "deepseek-flash" || roles.Second != "claude-haiku-5-5" {
		t.Fatalf("роли: %+v", roles)
	}

	// Поменяли местами: основная — выбранная модель второго слота с уровнем основной роли.
	agent.applyRoles(true, true)
	if main := agent.mainModel(); main.Name() != "claude-haiku-5-5" || main.config.Effort != "high" {
		t.Fatalf("после смены основная: %s %s", main.Name(), main.config.Effort)
	}
	if shadow := agent.currentShadow(); shadow.Name() != "deepseek-flash" || !shadow.Cost(usage).Equal(decimal.RequireFromString("0.03")) {
		t.Fatalf("после смены тень: %s %s", shadow.Name(), shadow.Cost(usage))
	}

	// Маркировки выбирают модель слота сами: из окружения слота, а не поверх выбора агента.
	if model := agent.SlotModel(true, "deepseek-v4-pro"); model.Name() != "deepseek-v4-pro" ||
		!model.Cost(usage).Equal(decimal.RequireFromString("0.9")) || model.config.Effort != "high" {
		t.Fatalf("маркировки, модель из окружения: %s %s %s", model.Name(), model.Cost(usage), model.config.Effort)
	}
	if model := agent.SlotModel(false, "claude-opus-5-6"); model.Name() != "claude-opus-5-6" || !model.Vision() || model.config.Effort != "low" {
		t.Fatalf("маркировки, второй слот: %s vision=%v %s", model.Name(), model.Vision(), model.config.Effort)
	}
	// Не задано или не из списка слота — модель, выбранная для агента.
	for _, choice := range []string{"", "claude-opus-5-6"} {
		if model := agent.SlotModel(true, choice); model.Name() != "deepseek-flash" {
			t.Fatalf("маркировки %q: %s, нужна модель агента", choice, model.Name())
		}
	}
	if main := agent.mainModel(); main.Name() != "claude-haiku-5-5" {
		t.Fatalf("выбор маркировок поменял агента: %s", main.Name())
	}

	// Агент выбрал модель без зрения — модель маркировок со зрением фото всё равно видит.
	pair := modelSlotsForTest()
	pair.First = NewAgentModelClient(AgentModelConfig{APIKey: "d", Model: "deepseek-flash", Vision: true})
	sighted := &TNVEDAgentService{}
	sighted.SetModels(pair)
	sighted.setSlotModels("deepseek-v4-pro", "")
	if model := sighted.SlotModel(true, "deepseek-flash"); model.Name() != "deepseek-flash" || !model.Vision() {
		t.Fatalf("маркировки поверх агента без зрения: %s vision=%v", model.Name(), model.Vision())
	}

	// Сохранённая модель не из списка слота (окружение поменяли) — модель из окружения.
	agent.firstModel = "claude-opus-5-6"
	agent.applyRoles(false, true)
	if main := agent.mainModel(); main.Name() != "deepseek-v4-pro" || !main.Cost(usage).Equal(decimal.RequireFromString("0.9")) {
		t.Fatalf("не из списка: %s %s", main.Name(), main.Cost(usage))
	}
}
