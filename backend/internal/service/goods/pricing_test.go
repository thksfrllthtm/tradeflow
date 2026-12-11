package goods

import (
	"context"
	"errors"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ai"
)

// Проверка идёт до обращения к репозиторию, поэтому хватает nil-репозитория.
func TestSetPriceAIRejectsUnknownProviderAndModel(t *testing.T) {
	pricing := NewPricingService(nil, ai.NewDeepSeekClient("", "deepseek-flash"), ai.NewClaudePriceClient("", "claude-opus-5-5"))
	for name, testCase := range map[string]struct{ provider, model, field string }{
		"model of another provider": {PriceAIDeepSeek, "claude-opus-5-5", "model"},
		"unknown provider":          {"openai", "", "provider"},
	} {
		var validation *service.ValidationError
		if _, err := pricing.SetPriceAI(context.Background(), testCase.provider, testCase.model, 1); !errors.As(err, &validation) || validation.Field != testCase.field {
			t.Fatalf("%s: expected validation error on %q, got %v", name, testCase.field, err)
		}
	}
}

// Проверка цен идёт к ИИ из настроек (без базы — DeepSeek) и ходом проверки: без цены программы — ошибка проверки.
// Контекст отменён заранее, поэтому даже при ошибке в коде запрос в сеть не уйдёт.
func TestCheckPricesUsesChosenAIAndCheckValidation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := ai.PriceWeightsRequest{Groups: []ai.PriceGroup{{Code: "8201100000", Products: []ai.PriceProduct{{ID: "p1", Name: "Лопата", Quantity: 10}}}}}
	noDeepSeek := NewPricingService(nil, ai.NewDeepSeekClient("", "deepseek-flash"), ai.NewClaudePriceClient("claude-key", "claude-opus-5-5"))
	if _, err := noDeepSeek.CheckPrices(ctx, 1, request); !errors.Is(err, ai.ErrAINotConfigured) {
		t.Fatalf("default provider is DeepSeek: expected %v, got %v", ai.ErrAINotConfigured, err)
	}
	pricing := NewPricingService(nil, ai.NewDeepSeekClient("test-key", "deepseek-flash"), ai.NewClaudePriceClient("", "claude-opus-5-5"))
	var validation *service.ValidationError
	if _, err := pricing.CheckPrices(ctx, 1, request); !errors.As(err, &validation) || validation.Field != "groups" {
		t.Fatalf("check without program price: expected validation error on groups, got %v", err)
	}
}
