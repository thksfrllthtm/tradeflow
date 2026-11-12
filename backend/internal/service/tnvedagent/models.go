package tnvedagent

// Роли моделей: основная (подбор, справочник, «Документы для ввоза») и тень. Пара моделей задаётся
// переменными окружения (TNVED_AI_* и TNVED_AI_SHADOW_*); администратор на странице «Обновление данных»
// меняет их местами и выключает тень. Уровень размышлений — по роли, а не по модели: основной
// TNVED_AI_EFFORT (под-агентам документов — TNVED_AI_DOCUMENTS_EFFORT), тени TNVED_AI_SHADOW_EFFORT.
// Выбор хранится в app_settings и действует со следующего хода: идущий ход доигрывает своей моделью.

import (
	"context"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

const (
	modelsSwappedSetting = "agent_models_swapped"
	shadowEnabledSetting = "agent_shadow_enabled"
)

// ModelPair — модели из переменных окружения: First — TNVED_AI_*, Second — TNVED_AI_SHADOW_* (nil — второй нет).
type ModelPair struct {
	First, Second   *AgentModelClient
	MainEffort      string
	DocumentsEffort string
	ShadowEffort    string
	Shadow          ShadowSettings
}

// ModelRoles — что сейчас в ролях (для страницы «Обновление данных»).
type ModelRoles struct {
	First   string `json:"first"`
	Second  string `json:"second"`
	Swapped bool   `json:"swapped"`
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

// applyRoles — клиенты ролей с уровнем размышлений своей роли.
func (s *TNVEDAgentService) applyRoles(swapped, shadowOn bool) {
	main, second := s.pair.First, s.pair.Second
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
	s.rolesMu.Lock()
	defer s.rolesMu.Unlock()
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
	roles := ModelRoles{Swapped: s.swapped, ShadowEnabled: s.shadow != nil, ShadowAvailable: s.shadowAvailable()}
	if s.pair.First != nil {
		roles.First = s.pair.First.Name()
	}
	if s.pair.Second.Configured() {
		roles.Second = s.pair.Second.Name()
	}
	return roles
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
	s.applyRoles(swapped == "true", shadow != "false")
	return nil
}

// ChangeModelRoles — администратор поменял модели местами или включил/выключил тень.
func (s *TNVEDAgentService) ChangeModelRoles(ctx context.Context, swapped, shadowOn bool, userID int64) error {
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
