package nct

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client := NewClient("secret-key", server.URL+"/gwp", 1000)
	client.retryDelay = time.Millisecond
	return client
}

func TestClientCreateSendsKeyAndBody(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/gwp/portal/api/v1/products/requests" {
			t.Errorf("запрос %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("X-API-KEY") != "secret-key" {
			t.Errorf("ключ %q", r.Header.Get("X-API-KEY"))
		}
		var body ProductRequest
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.OKTRU != "1068-0010-0001-100042624" || !body.AutoPublication || body.IsGov {
			t.Errorf("тело %+v, %v", body, err)
		}
		w.Write([]byte(`{"id":4125}`))
	})
	id, err := client.CreateRequest(context.Background(), ProductRequest{OKTRU: "1068-0010-0001-100042624", AutoPublication: true})
	if err != nil || id != 4125 {
		t.Fatalf("id=%d err=%v", id, err)
	}
}

func TestClientRetries429ThenSucceeds(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) < 3 {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Write([]byte(`{"id":7}`))
	})
	id, err := client.CreateRequest(context.Background(), ProductRequest{OKTRU: "x"})
	if err != nil || id != 7 || calls.Load() != 3 {
		t.Fatalf("id=%d err=%v calls=%d", id, err, calls.Load())
	}
}

func TestClient429GivesUpAfterMaxAttempts(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusTooManyRequests)
	})
	_, _, err := client.Status(context.Background(), 1)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != 429 || calls.Load() != maxAttempts {
		t.Fatalf("err=%v calls=%d", err, calls.Load())
	}
}

func TestClient422KeepsMessageAndDoesNotRetry(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		w.Write([]byte(`{"code":"VALIDATION_ERROR","message":"Заполните обязательное поле «Страна происхождения»"}`))
	})
	err := client.SendToModeration(context.Background(), 4125)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != 422 || apiErr.Code != "VALIDATION_ERROR" || !apiErr.Definite() {
		t.Fatalf("err=%#v", err)
	}
	if !strings.Contains(err.Error(), "Страна происхождения") || calls.Load() != 1 {
		t.Fatalf("текст %q, вызовов %d", err.Error(), calls.Load())
	}
}

// POST не повторяется на 500: сервер мог уже создать заявку. GET повторяется.
func TestClientRetries5xxOnlyForRepeatable(t *testing.T) {
	var calls atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	})
	if _, err := client.CreateRequest(context.Background(), ProductRequest{OKTRU: "x"}); err == nil || calls.Load() != 1 {
		t.Fatalf("POST: err=%v calls=%d", err, calls.Load())
	}
	calls.Store(0)
	if _, err := client.Duplicates(context.Background(), 1); err == nil || calls.Load() != maxAttempts {
		t.Fatalf("GET: err=%v calls=%d", err, calls.Load())
	}
}

func TestClient401HidesKey(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) })
	_, err := client.Attributes(context.Background())
	if err == nil || strings.Contains(err.Error(), "secret-key") || !strings.Contains(err.Error(), "401") {
		t.Fatalf("err=%v", err)
	}
}

func TestClientThrottles(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	defer server.Close()
	client := NewClient("k", server.URL, 20) // 50 мс между запросами
	start := time.Now()
	for range 3 {
		if _, err := client.Duplicates(context.Background(), 1); err != nil {
			t.Fatal(err)
		}
	}
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Fatalf("3 запроса за %v — троттлинг не сработал", elapsed)
	}
}

func TestClientStatusParsesFields(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":"underRevision","value":"На доработке","comment":"Исправьте","revisionDetails":[{"attributeCode":"name_ru","value":"x","comment":"Уточните"}],"nextAction":{"method":"GET","endpoint":"/gwp/portal/api/v1/products/requests/1/duplicates"}}`))
	})
	status, raw, err := client.Status(context.Background(), 1)
	if err != nil || status.Code != "underRevision" || len(status.RevisionDetails) != 1 || status.NextAction == nil || len(raw) == 0 {
		t.Fatalf("status=%+v err=%v", status, err)
	}
}

func TestClientNotConfigured(t *testing.T) {
	if _, err := NewClient("", "https://x", 1).Attributes(context.Background()); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("err=%v", err)
	}
}

// Настоящий НКТ присылает совпадение долей (0.857), спецификация — процентами (97.2): наружу — проценты.
func TestClientDuplicatesSimilarityInPercent(t *testing.T) {
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"ntin":"a","similarity":0.857},{"ntin":"b","similarity":97.2}]`))
	})
	got, err := client.Duplicates(context.Background(), 1)
	if err != nil || len(got) != 2 || int(got[0].Similarity*10+0.5) != 857 || got[1].Similarity != 97.2 {
		t.Fatalf("%+v %v", got, err)
	}
}
