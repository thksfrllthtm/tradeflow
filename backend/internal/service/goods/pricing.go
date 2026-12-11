package goods

// Unit price hints for distributing a budget over an estimate: price history
// from saved calculations and DeepSeek suggestions. Final prices are computed
// in the browser; nothing here knows the budget.

import (
	"context"
	"slices"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ai"
)

type PricingService struct {
	repository *repository.Repository
	deepSeek   *ai.DeepSeekClient
	claude     *ai.DeepSeekClient
}

func NewPricingService(repo *repository.Repository, deepSeek, claude *ai.DeepSeekClient) *PricingService {
	return &PricingService{repository: repo, deepSeek: deepSeek, claude: claude}
}

// Какой ИИ даёт цены «По товарам»: одна настройка на всех, меняет администратор.
const (
	priceAISettingKey = "pricing_ai"
	PriceAIDeepSeek   = "deepseek"
	PriceAIClaude     = "claude"
	// Модель своя у каждого провайдера: ключ priceAIModelSettingKey + провайдер.
	priceAIModelSettingKey = "pricing_ai_model_"
)

// priceAIModels — модели, которые администратор может выбрать у провайдера.
var priceAIModels = map[string][]string{
	PriceAIDeepSeek: {"deepseek-flash", "deepseek-v4-pro"},
	PriceAIClaude:   {"claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"},
}

type PriceAIOption struct {
	Provider string `json:"provider"`
	// Model — выбранная модель провайдера (не задана или вне списка — из переменных окружения).
	Model     string   `json:"model"`
	Models    []string `json:"models"`
	Available bool     `json:"available"`
}

type PriceAISettings struct {
	Provider string          `json:"provider"`
	Options  []PriceAIOption `json:"options"`
}

func (s *PricingService) priceAIClient(provider string) *ai.DeepSeekClient {
	if provider == PriceAIClaude {
		return s.claude
	}
	return s.deepSeek
}

// PriceAI — выбранный ИИ цен (по умолчанию DeepSeek), модели провайдеров и какие доступны на сервере.
func (s *PricingService) PriceAI(ctx context.Context) (PriceAISettings, error) {
	settings := PriceAISettings{Provider: PriceAIDeepSeek}
	if s.repository != nil {
		value, err := s.repository.Setting(ctx, priceAISettingKey)
		if err != nil {
			return PriceAISettings{}, err
		}
		if value == PriceAIClaude {
			settings.Provider = value
		}
	}
	for _, provider := range []string{PriceAIDeepSeek, PriceAIClaude} {
		client := s.priceAIClient(provider)
		option := PriceAIOption{Provider: provider, Model: client.Model(), Models: priceAIModels[provider], Available: client.Configured()}
		if s.repository != nil {
			value, err := s.repository.Setting(ctx, priceAIModelSettingKey+provider)
			if err != nil {
				return PriceAISettings{}, err
			}
			if slices.Contains(option.Models, value) {
				option.Model = value
			}
		}
		settings.Options = append(settings.Options, option)
	}
	return settings, nil
}

// SetPriceAI делает провайдера текущим; model не пустая — ещё и модель этого провайдера.
func (s *PricingService) SetPriceAI(ctx context.Context, provider, model string, userID int64) (PriceAISettings, error) {
	if provider != PriceAIDeepSeek && provider != PriceAIClaude {
		return PriceAISettings{}, &service.ValidationError{Field: "provider", Message: "Неизвестный ИИ: deepseek или claude"}
	}
	if model != "" {
		if !slices.Contains(priceAIModels[provider], model) {
			return PriceAISettings{}, &service.ValidationError{Field: "model", Message: "Неизвестная модель: " + strings.Join(priceAIModels[provider], ", ")}
		}
		if err := s.repository.SaveSetting(ctx, priceAIModelSettingKey+provider, model, userID); err != nil {
			return PriceAISettings{}, err
		}
	}
	if err := s.repository.SaveSetting(ctx, priceAISettingKey, provider, userID); err != nil {
		return PriceAISettings{}, err
	}
	return s.PriceAI(ctx)
}

// chosenPriceAI — клиент и модель ИИ цен, выбранные администратором.
func (s *PricingService) chosenPriceAI(ctx context.Context) (*ai.DeepSeekClient, string, error) {
	settings, err := s.PriceAI(ctx)
	if err != nil {
		return nil, "", err
	}
	model := ""
	for _, option := range settings.Options {
		if option.Provider == settings.Provider {
			model = option.Model
		}
	}
	return s.priceAIClient(settings.Provider), model, nil
}

func (s *PricingService) SuggestPrices(ctx context.Context, userID int64, request ai.PriceWeightsRequest) ([]ai.SuggestedPrice, error) {
	client, model, err := s.chosenPriceAI(ctx)
	if err != nil {
		return nil, err
	}
	return client.SuggestUnitPricesModel(ctx, userID, model, request)
}

// CheckPrices — проверка цен ИИ после подбора под кассу: только явные выбросы (пустой срез — нет выбросов).
func (s *PricingService) CheckPrices(ctx context.Context, userID int64, request ai.PriceWeightsRequest) ([]ai.SuggestedPrice, error) {
	client, model, err := s.chosenPriceAI(ctx)
	if err != nil {
		return nil, err
	}
	return client.CheckUnitPricesModel(ctx, userID, model, request)
}

type UnitPrice struct {
	Code      string  `json:"code"`
	UnitPrice float64 `json:"unitPrice"`
}

// PriceHistory returns the latest known unit price for each code. userID is
// the estimate scope (repository.AllUsers for an administrator).
func (s *PricingService) PriceHistory(ctx context.Context, userID, estimateID int64, codes []string) ([]UnitPrice, error) {
	unique := make([]string, 0, len(codes))
	seen := map[string]bool{}
	for _, code := range codes {
		code = strings.TrimSpace(code)
		if code != "" && len(code) <= 64 && !seen[code] {
			seen[code] = true
			unique = append(unique, code)
		}
	}
	if len(unique) > ai.MaxPriceGroups {
		return nil, &service.ValidationError{Field: "codes", Message: "Слишком много кодов"}
	}
	result := []UnitPrice{}
	if len(unique) == 0 || s.repository == nil {
		return result, nil
	}
	prices, err := s.repository.UnitPriceHistory(ctx, userID, estimateID, unique)
	if err != nil {
		return nil, err
	}
	for _, code := range unique {
		if price, ok := prices[code]; ok {
			result = append(result, UnitPrice{Code: code, UnitPrice: price})
		}
	}
	return result, nil
}
