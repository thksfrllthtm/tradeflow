package goods

// Unit price hints for distributing a budget over an estimate: price history
// from saved calculations and DeepSeek suggestions. Final prices are computed
// in the browser; nothing here knows the budget.

import (
	"context"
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
)

type PriceAIOption struct {
	Provider  string `json:"provider"`
	Model     string `json:"model"`
	Available bool   `json:"available"`
}

type PriceAISettings struct {
	Provider string          `json:"provider"`
	Options  []PriceAIOption `json:"options"`
}

// PriceAI — выбранный ИИ цен (по умолчанию DeepSeek) и какие доступны на сервере.
func (s *PricingService) PriceAI(ctx context.Context) (PriceAISettings, error) {
	provider := PriceAIDeepSeek
	if s.repository != nil {
		value, err := s.repository.Setting(ctx, priceAISettingKey)
		if err != nil {
			return PriceAISettings{}, err
		}
		if value == PriceAIClaude {
			provider = value
		}
	}
	return PriceAISettings{Provider: provider, Options: []PriceAIOption{
		{Provider: PriceAIDeepSeek, Model: s.deepSeek.Model(), Available: s.deepSeek.Configured()},
		{Provider: PriceAIClaude, Model: s.claude.Model(), Available: s.claude.Configured()},
	}}, nil
}

func (s *PricingService) SetPriceAI(ctx context.Context, provider string, userID int64) (PriceAISettings, error) {
	if provider != PriceAIDeepSeek && provider != PriceAIClaude {
		return PriceAISettings{}, &service.ValidationError{Field: "provider", Message: "Неизвестный ИИ: deepseek или claude"}
	}
	if err := s.repository.SaveSetting(ctx, priceAISettingKey, provider, userID); err != nil {
		return PriceAISettings{}, err
	}
	return s.PriceAI(ctx)
}

func (s *PricingService) SuggestPrices(ctx context.Context, userID int64, request ai.PriceWeightsRequest) ([]ai.SuggestedPrice, error) {
	settings, err := s.PriceAI(ctx)
	if err != nil {
		return nil, err
	}
	if settings.Provider == PriceAIClaude {
		return s.claude.SuggestUnitPrices(ctx, userID, request)
	}
	return s.deepSeek.SuggestUnitPrices(ctx, userID, request)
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
