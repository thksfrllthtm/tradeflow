package ai

// Подбор цен через Claude (Anthropic Messages API, официальный Go SDK): та же системная подсказка и
// тот же разбор ответа, что у DeepSeek. Размышления — adaptive (у Opus 5.5 всегда включены), глубина — high;
// отказ модели по политике безопасности сервер повторяет на запасной модели (fallbacks "default").

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

const (
	claudePriceMaxTokens = 16000
	// С размышлениями ответ на сотни товаров идёт дольше, чем у DeepSeek без них.
	claudePriceTimeout = 3 * time.Minute
)

func (c *DeepSeekClient) claudeContent(ctx context.Context, model, prompt string) (string, error) {
	options := []option.RequestOption{option.WithAPIKey(c.apiKey), option.WithRequestTimeout(claudePriceTimeout), option.WithMaxRetries(2)}
	if c.endpoint != "" {
		options = append(options, option.WithBaseURL(c.endpoint))
	}
	client := anthropic.NewClient(options...)
	response, err := client.Beta.Messages.New(ctx, anthropic.BetaMessageNewParams{
		Model:        anthropic.Model(model),
		MaxTokens:    claudePriceMaxTokens,
		System:       []anthropic.BetaTextBlockParam{{Text: priceWeightsSystemPrompt}},
		Messages:     []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(prompt))},
		OutputConfig: anthropic.BetaOutputConfigParam{Effort: anthropic.BetaOutputConfigEffortHigh},
		Betas:        []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01},
		Fallbacks:    anthropic.BetaFallbacksParamOfDefault(),
	})
	if err != nil {
		return "", claudePriceError(ctx, err)
	}
	if response.StopReason == anthropic.BetaStopReasonRefusal {
		return "", ErrAIRequestRejected
	}
	texts := []string{}
	for _, block := range response.Content {
		if text, ok := block.AsAny().(anthropic.BetaTextBlock); ok {
			texts = append(texts, text.Text)
		}
	}
	return strings.Join(texts, "\n"), nil
}

// claudePriceError — ошибка API Claude в ошибки ИИ программы (как у DeepSeek).
func claudePriceError(ctx context.Context, err error) error {
	log.Printf("claude prices: %v", err)
	var apiError *anthropic.Error
	if errors.As(err, &apiError) {
		switch status := apiError.StatusCode; {
		case status == http.StatusUnauthorized, status == http.StatusForbidden:
			return ErrAIUnauthorized
		case status == http.StatusTooManyRequests:
			return ErrAIRateLimited
		case status == http.StatusBadRequest, status == http.StatusUnprocessableEntity:
			return ErrAIRequestRejected
		case status == http.StatusNotFound:
			return ErrAIModelUnavailable
		case status >= 500:
			return ErrAIUnavailable
		}
		return ErrAIBadResponse
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ErrAITimeout
	}
	return ErrAIUnavailable
}
