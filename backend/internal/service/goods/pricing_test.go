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
