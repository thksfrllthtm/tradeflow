package tnvedagent

import (
	"context"
	"encoding/json"
	"testing"
	"time"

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
	if err := agent.ChangeModelRoles(context.Background(), false, true, 1); err == nil {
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
	if err := agent.ChangeModelRoles(context.Background(), true, false, 1); err == nil {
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
