package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// claudeServer отвечает как Anthropic Messages API: текстом text со stop_reason stop.
func claudeServer(t *testing.T, status int, stop, text string, inspect func(body map[string]any, r *http.Request)) *DeepSeekClient {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("request body is not JSON: %v", err)
		}
		if inspect != nil {
			inspect(body, r)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if status != http.StatusOK {
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "error", "error": map[string]any{"type": "invalid_request_error", "message": "bad"}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_1", "type": "message", "role": "assistant", "model": body["model"], "stop_reason": stop,
			"content": []any{map[string]any{"type": "thinking", "thinking": "", "signature": "s"}, map[string]any{"type": "text", "text": text}},
			"usage":   map[string]any{"input_tokens": 10, "output_tokens": 10},
		})
	}))
	t.Cleanup(server.Close)
	client := NewClaudePriceClient("claude-key", "claude-opus-5-5")
	client.endpoint = server.URL
	return client
}

func TestClaudeSuggestsPricesWithSamePrompt(t *testing.T) {
	answer := `{"prices":[{"id":"p1","unitPrice":2.1,"reason":"штыковая"},{"id":"p2","unitPrice":1.9,"reason":"совковая"},{"id":"p3","unitPrice":0.4,"reason":"трикотаж"}]}`
	client := claudeServer(t, http.StatusOK, "end_turn", "```json\n"+answer+"\n```", func(body map[string]any, r *http.Request) {
		if r.URL.Path != "/v1/messages" || r.Header.Get("X-Api-Key") != "claude-key" {
			t.Errorf("unexpected request %s, key %q", r.URL.Path, r.Header.Get("X-Api-Key"))
		}
		if !strings.Contains(r.Header.Get("Anthropic-Beta"), "server-side-fallback-2026-07-01") || body["fallbacks"] != "default" {
			t.Errorf("refusal fallback must be on: beta %q, fallbacks %v", r.Header.Get("Anthropic-Beta"), body["fallbacks"])
		}
		if body["model"] != "claude-opus-5-5" {
			t.Errorf("unexpected model %v", body["model"])
		}
		system, _ := json.Marshal(body["system"])
		if !strings.Contains(string(system), "Одна марка, разные модели") {
			t.Errorf("system prompt must be the shared price prompt, got %s", system)
		}
		// Opus 5.5: ни temperature, ни выключенных размышлений — иначе 400.
		if _, ok := body["temperature"]; ok {
			t.Errorf("temperature must not be sent")
		}
		if _, ok := body["thinking"]; ok {
			t.Errorf("thinking must not be sent")
		}
		messages, _ := json.Marshal(body["messages"])
		if !strings.Contains(string(messages), "Лопата штыковая") || strings.Contains(string(messages), "budget") {
			t.Errorf("products without budget expected, got %s", messages)
		}
	})
	prices, err := client.SuggestUnitPrices(context.Background(), 1, testPriceRequest)
	if err != nil {
		t.Fatalf("SuggestUnitPrices: %v", err)
	}
	if len(prices) != 3 || prices[0].ID != "p1" || prices[0].UnitPrice != 2.1 || prices[0].Code != "8201100000" {
		t.Fatalf("unexpected prices %+v", prices)
	}
}

func TestClaudeRefusalAndErrors(t *testing.T) {
	if _, err := claudeServer(t, http.StatusOK, "refusal", "", nil).SuggestUnitPrices(context.Background(), 1, testPriceRequest); !errors.Is(err, ErrAIRequestRejected) {
		t.Fatalf("refusal: got %v", err)
	}
	if _, err := claudeServer(t, http.StatusUnauthorized, "", "", nil).SuggestUnitPrices(context.Background(), 1, testPriceRequest); !errors.Is(err, ErrAIUnauthorized) {
		t.Fatalf("401: got %v", err)
	}
	if _, err := NewClaudePriceClient("", "claude-opus-5-5").SuggestUnitPrices(context.Background(), 1, testPriceRequest); !errors.Is(err, ErrAINotConfigured) {
		t.Fatalf("no key: got %v", err)
	}
}

// Проверка цен через Claude уходит со своей системной подсказкой; пустой список — выбросов нет.
func TestClaudeCheckUsesCheckPrompt(t *testing.T) {
	client := claudeServer(t, http.StatusOK, "end_turn", `{"prices":[]}`, func(body map[string]any, _ *http.Request) {
		if body["model"] != "claude-sonnet-5-5" {
			t.Errorf("unexpected model %v", body["model"])
		}
		system, _ := json.Marshal(body["system"])
		if !strings.Contains(string(system), "только слишком дорогие товары") || strings.Contains(string(system), "Одна марка, разные модели") {
			t.Errorf("system prompt must be the price check prompt, got %s", system)
		}
		messages, _ := json.Marshal(body["messages"])
		if !strings.Contains(string(messages), `\"unitPrice\":2.15`) {
			t.Errorf("program prices expected, got %s", messages)
		}
	})
	prices, err := client.CheckUnitPricesModel(context.Background(), 1, "claude-sonnet-5-5", testCheckRequest())
	if err != nil || prices == nil || len(prices) != 0 {
		t.Fatalf("expected empty non-nil prices, got %+v, %v", prices, err)
	}
}
