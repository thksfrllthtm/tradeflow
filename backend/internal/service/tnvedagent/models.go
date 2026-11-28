package tnvedagent

// Роли моделей: основная (подбор, справочник, «Документы для ввоза») и тень. Пара моделей задаётся
// переменными окружения (TNVED_AI_* и TNVED_AI_SHADOW_*); администратор на странице «Обновление данных»
// меняет их местами и выключает тень. Уровень размышлений — по роли, а не по модели: основной
// TNVED_AI_EFFORT (под-агентам документов — TNVED_AI_DOCUMENTS_EFFORT), тени TNVED_AI_SHADOW_EFFORT.
// Внутри каждой из двух моделей (слота) администратор выбирает модель того же провайдера (ключ и адрес — из
// окружения). Выбор хранится в app_settings и действует со следующего хода: идущий ход доигрывает своей моделью.

import (
	"context"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/shopspring/decimal"
)

const (
	modelsSwappedSetting = "agent_models_swapped"
	shadowEnabledSetting = "agent_shadow_enabled"
	firstModelSetting    = "agent_model_first"
	secondModelSetting   = "agent_model_second"
)

// modelPrice — цены модели (USD за 1 млн токенов) и видит ли она фото; для моделей, выбранных вместо модели из окружения.
type modelPrice struct {
	input, cached, output string
	vision                bool
	// longPrompt — ввод больше стольких токенов — все цены ×5 (Claude Haiku); 0 — цена одна.
	longPrompt int64
}

var modelPrices = map[string]modelPrice{
	"deepseek-flash":    {input: "0.30", cached: "0.006", output: "1.20", vision: true},
	"deepseek-v4-pro":   {input: "1.32", cached: "0.044", output: "3.96"},
	"claude-haiku-5-5":  {input: "0.10", cached: "0.01", output: "0.50", vision: true, longPrompt: 100_000},
	"claude-sonnet-5-5": {input: "2", cached: "0.10", output: "10", vision: true},
	"claude-opus-5-5":   {input: "4", cached: "0.20", output: "20", vision: true},
}

var longPromptFactor = decimal.NewFromInt(5)

// Models — модели, которые можно выбрать в этом слоте: у того же провайдера. Пусто — только модель из окружения.
func (c *AgentModelClient) Models() []string {
	switch {
	case c == nil:
		return []string{}
	case c.config.Provider == providerAnthropic:
		return []string{"claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"}
	case strings.Contains(c.config.BaseURL, "api.deepseek.com"):
		return []string{"deepseek-flash", "deepseek-v4-pro"}
	}
	return []string{}
}

// WithModel — тот же слот (ключ, адрес, провайдер) с другой моделью и её ценами; фото — если их видят и слот, и модель.
// Модель из окружения, "" или не из списка слота — клиент как есть.
func (c *AgentModelClient) WithModel(model string) *AgentModelClient {
	price, ok := modelPrices[model]
	if c == nil || model == c.config.Model || !ok || !slices.Contains(c.Models(), model) {
		return c
	}
	clone := *c
	clone.config.Model = model
	clone.config.Vision = c.config.Vision && price.vision
	clone.config.PriceInput = decimal.RequireFromString(price.input)
	clone.config.PriceCached = decimal.RequireFromString(price.cached)
	clone.config.PriceOutput = decimal.RequireFromString(price.output)
	clone.config.LongPromptTokens, clone.config.LongPriceFactor = price.longPrompt, longPromptFactor
	return &clone
}

// ModelPair — модели из переменных окружения: First — TNVED_AI_*, Second — TNVED_AI_SHADOW_* (nil — второй нет).
type ModelPair struct {
	First, Second   *AgentModelClient
	MainEffort      string
	DocumentsEffort string
	ShadowEffort    string
	Shadow          ShadowSettings
}

// ModelRoles — что сейчас в ролях (для страницы «Обновление данных»). First, Second — выбранные модели слотов,
// FirstModels, SecondModels — из чего можно выбрать (пусто — только модель из окружения).
type ModelRoles struct {
	First        string   `json:"first"`
	Second       string   `json:"second"`
	FirstModels  []string `json:"firstModels"`
	SecondModels []string `json:"secondModels"`
	Swapped      bool     `json:"swapped"`
	// ShadowEnabled — тень работает; ShadowAvailable — её можно включить (вторая модель с ключом и бюджет).
	ShadowEnabled   bool `json:"shadowEnabled"`
	ShadowAvailable bool `json:"shadowAvailable"`
}

// SetModels — пара моделей при запуске: First основная, Second тень (если есть ключ и бюджет).
func (s *TNVEDAgentService) SetModels(pair ModelPair) {
	s.pair, s.shadowSettings = pair, pair.Shadow
	if !s.shadowAvailable() {
		log.Printf("shadow: выключена — нужны TNVED_AI_SHADOW_MODEL с ключом и TNVED_AI_SHADOW_BUDGET_USD > 0")
	}
	s.applyRoles(false, true)
}

func (s *TNVEDAgentService) shadowAvailable() bool {
	return s.pair.Second.Configured() && s.pair.Shadow.BudgetUSD.IsPositive()
}

// applyRoles — клиенты ролей из слотов с выбранными моделями и уровнем размышлений своей роли.
func (s *TNVEDAgentService) applyRoles(swapped, shadowOn bool) {
	s.rolesMu.Lock()
	defer s.rolesMu.Unlock()
	main, second := s.pair.First.WithModel(s.firstModel), s.pair.Second.WithModel(s.secondModel)
	swapped = swapped && second.Configured()
	if swapped {
		main, second = second, main
	}
	var model, documents *AgentModelClient
	if main != nil {
		model = main.WithEffort(s.pair.MainEffort)
		if s.pair.DocumentsEffort != "" {
			documents = main.WithEffort(s.pair.DocumentsEffort)
		}
	}
	var shadow shadowModel
	if shadowOn && s.shadowAvailable() && second.Configured() {
		shadow = second.WithEffort(s.pair.ShadowEffort)
	}
	if model != nil {
		s.model = model
	}
	s.documentsModel, s.shadow, s.swapped = documents, shadow, swapped
}

// mainModel — основная модель сейчас. Ход берёт её один раз в начале и доигрывает ею.
func (s *TNVEDAgentService) mainModel() *AgentModelClient {
	s.rolesMu.RLock()
	defer s.rolesMu.RUnlock()
	return s.model
}

// currentShadow — модель тени сейчас; nil — тени нет.
func (s *TNVEDAgentService) currentShadow() shadowModel {
	s.rolesMu.RLock()
	defer s.rolesMu.RUnlock()
	return s.shadow
}

// ModelRoles — модели в ролях сейчас.
func (s *TNVEDAgentService) ModelRoles() ModelRoles {
	s.rolesMu.RLock()
	defer s.rolesMu.RUnlock()
	roles := ModelRoles{
		Swapped: s.swapped, ShadowEnabled: s.shadow != nil, ShadowAvailable: s.shadowAvailable(),
		FirstModels: s.pair.First.Models(), SecondModels: []string{},
	}
	if s.pair.First != nil {
		roles.First = s.pair.First.WithModel(s.firstModel).Name()
	}
	if s.pair.Second.Configured() {
		roles.Second = s.pair.Second.WithModel(s.secondModel).Name()
		roles.SecondModels = s.pair.Second.Models()
	}
	return roles
}

// checkSlotModel — модель можно выбрать в слоте: из окружения или из списка слота.
func checkSlotModel(slot *AgentModelClient, model, field string) error {
	if model == "" || slot.Configured() && (model == slot.Name() || slices.Contains(slot.Models(), model)) {
		return nil
	}
	return &service.ValidationError{Field: field, Message: "Модель «" + model + "» в этом слоте выбрать нельзя"}
}

// LoadModelRoles — выбор администратора из базы (при запуске); не задан — First основная, тень включена.
func (s *TNVEDAgentService) LoadModelRoles(ctx context.Context) error {
	swapped, err := s.repository.Setting(ctx, modelsSwappedSetting)
	if err != nil {
		return err
	}
	shadow, err := s.repository.Setting(ctx, shadowEnabledSetting)
	if err != nil {
		return err
	}
	first, err := s.repository.Setting(ctx, firstModelSetting)
	if err != nil {
		return err
	}
	second, err := s.repository.Setting(ctx, secondModelSetting)
	if err != nil {
		return err
	}
	// Модель не из списка слота (поменяли окружение) — WithModel возьмёт модель из окружения.
	s.setSlotModels(first, second)
	s.applyRoles(swapped == "true", shadow != "false")
	return nil
}

// setSlotModels — выбранные модели слотов; "" — не менять.
func (s *TNVEDAgentService) setSlotModels(first, second string) {
	s.rolesMu.Lock()
	defer s.rolesMu.Unlock()
	if first != "" {
		s.firstModel = first
	}
	if second != "" {
		s.secondModel = second
	}
}

// ChangeModelRoles — администратор поменял модели местами, включил/выключил тень или выбрал модель слота
// (firstModel, secondModel; "" — не менять).
func (s *TNVEDAgentService) ChangeModelRoles(ctx context.Context, swapped, shadowOn bool, firstModel, secondModel string, userID int64) error {
	if err := checkSlotModel(s.pair.First, firstModel, "firstModel"); err != nil {
		return err
	}
	if err := checkSlotModel(s.pair.Second, secondModel, "secondModel"); err != nil {
		return err
	}
	if swapped && !s.pair.Second.Configured() {
		return &service.ValidationError{Field: "swapped", Message: "Второй модели нет: задайте TNVED_AI_SHADOW_MODEL и ключ"}
	}
	if shadowOn && !s.shadowAvailable() {
		return &service.ValidationError{Field: "shadowEnabled", Message: "Тень недоступна: нужны TNVED_AI_SHADOW_MODEL с ключом и TNVED_AI_SHADOW_BUDGET_USD больше 0"}
	}
	flag := map[bool]string{true: "true", false: "false"}
	if err := s.repository.SaveSetting(ctx, modelsSwappedSetting, flag[swapped], userID); err != nil {
		return err
	}
	if err := s.repository.SaveSetting(ctx, shadowEnabledSetting, flag[shadowOn], userID); err != nil {
		return err
	}
	for setting, model := range map[string]string{firstModelSetting: firstModel, secondModelSetting: secondModel} {
		if model == "" {
			continue
		}
		if err := s.repository.SaveSetting(ctx, setting, model, userID); err != nil {
			return err
		}
	}
	s.setSlotModels(firstModel, secondModel)
	s.applyRoles(swapped, shadowOn)
	return nil
}

// AskJSON — один короткий запрос основной модели без инструментов, ответ — JSON (подбор ОКТРУ в модуле НКТ).
// В дневной лимит агента не входит.
func (s *TNVEDAgentService) AskJSON(ctx context.Context, system, user string) (string, error) {
	reply, err := s.mainModel().CompleteJSON(ctx, []agentMessage{{Role: "system", Content: system}, {Role: "user", Content: user}})
	return reply.Content, err
}

// ModelConfigured — основная модель задана (ключ и название).
func (s *TNVEDAgentService) ModelConfigured() bool { return s.mainModel().Configured() }

// SlotModel — модель слота для разовых запросов вне агента (маркировки): first — TNVED_AI_*, иначе
// TNVED_AI_SHADOW_*; model — модель из списка слота, "" или не из списка — выбранная для агента; уровень
// размышлений роли слота (MainEffort, ShadowEffort) — независимо от того, кто сейчас основная и включена ли тень.
// Лимиты агента и бюджет тени не расходует. Слота нет — пустой клиент (Configured false, Name "").
func (s *TNVEDAgentService) SlotModel(first bool, model string) *AgentModelClient {
	s.rolesMu.RLock()
	defer s.rolesMu.RUnlock()
	slot, chosen, effort := s.pair.Second, s.secondModel, s.pair.ShadowEffort
	if first {
		slot, chosen, effort = s.pair.First, s.firstModel, s.pair.MainEffort
	}
	if slot == nil {
		return &AgentModelClient{}
	}
	if slices.Contains(slot.Models(), model) {
		chosen = model
	}
	return slot.WithModel(chosen).WithEffort(effort)
}

// AskJSON — один запрос модели без инструментов, ответ — JSON. В лог — модель, длительность, токены и цена
// (строка «ask-json:»), без текста запроса и ответа.
func (c *AgentModelClient) AskJSON(ctx context.Context, system, user string) (string, error) {
	return c.askJSON(ctx, system, user, 0)
}

// AskJSONImages — AskJSON с фото (data URL) в сообщении пользователя; модель должна уметь смотреть фото (Vision).
func (c *AgentModelClient) AskJSONImages(ctx context.Context, system, user string, images []string) (string, error) {
	return c.askJSON(ctx, system, photoContent(user, images), len(images))
}

func (c *AgentModelClient) askJSON(ctx context.Context, system string, user any, photos int) (string, error) {
	start := time.Now()
	reply, err := c.CompleteJSON(ctx, []agentMessage{{Role: "system", Content: system}, {Role: "user", Content: user}})
	ms := time.Since(start).Milliseconds()
	withPhotos := ""
	if photos > 0 {
		withPhotos = fmt.Sprintf(", фото %d", photos)
	}
	if err != nil {
		model := ""
		if c != nil {
			model = c.config.Model
		}
		log.Printf("ask-json: %s %d мс%s, ошибка: %v", model, ms, withPhotos, err)
		return reply.Content, err
	}
	usage := reply.Usage
	log.Printf("ask-json: %s %d мс%s, ввод %d (кэш %d), вывод %d, $%s", c.config.Model, ms, withPhotos,
		usage.PromptTokens, usage.CachedTokens, usage.CompletionTokens, c.Cost(usage).StringFixed(6))
	return reply.Content, err
}
