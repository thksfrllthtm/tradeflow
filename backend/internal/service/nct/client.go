package nct

// Клиент API Национального каталога товаров (nationalcatalog.kz, спецификация /gwp/portal/v3/api-docs/portal).
// Ключ — заголовок X-API-KEY из NCT_API_KEY_<компания>: только на сервере, в логи и тексты ошибок не попадает.
// Не чаще одного запроса в interval; на 429 — повтор с паузой (Retry-After, если есть). На 5xx и обрыв
// связи повторяются только запросы, которые безопасно повторить (GET, PUT, DELETE): повтор POST после
// ответа 500 может создать вторую заявку.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

var ErrNotConfigured = errors.New("ключи НКТ не заданы на сервере (NCT_API_KEY_<компания>)")

// APIError — ответ НКТ с кодом не 2xx. Message — текст из тела ответа ({"code","message"} или сам текст).
type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string {
	switch e.Status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Sprintf("НКТ не принял ключ API (%d)", e.Status)
	case http.StatusTooManyRequests:
		return "НКТ ограничил частоту запросов (429). Повторите позже"
	}
	if e.Message != "" {
		return fmt.Sprintf("НКТ (%d): %s", e.Status, e.Message)
	}
	return fmt.Sprintf("НКТ ответил кодом %d", e.Status)
}

// Definite — НКТ точно отказал (4xx): заявка не создана, повторять то же бесполезно.
func (e *APIError) Definite() bool { return e.Status >= 400 && e.Status < 500 }

const (
	requestTimeout = 60 * time.Second
	maxAttempts    = 4
)

type Client struct {
	apiKey, baseURL string
	httpClient      *http.Client
	interval        time.Duration // пауза между запросами (троттлинг)
	retryDelay      time.Duration // первая пауза перед повтором, дальше вдвое больше

	mu   sync.Mutex
	next time.Time
}

func NewClient(apiKey, baseURL string, requestsPerSecond float64) *Client {
	interval := time.Second
	if requestsPerSecond > 0 {
		interval = time.Duration(float64(time.Second) / requestsPerSecond)
	}
	return &Client{
		apiKey: strings.Join(strings.Fields(apiKey), ""), baseURL: strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{Timeout: requestTimeout}, interval: interval, retryDelay: 2 * time.Second,
	}
}

func (c *Client) Configured() bool { return c != nil && c.apiKey != "" && c.baseURL != "" }

// Attribute — атрибут заявки: значение или вложенные атрибуты (составной, например measure).
type Attribute struct {
	Code       string      `json:"code"`
	Value      string      `json:"value,omitempty"`
	Attributes []Attribute `json:"attributes,omitempty"`
}

// ProductRequest — тело создания и обновления базовой карточки (isGov=false).
type ProductRequest struct {
	OKTRU           string      `json:"oktru"`
	AutoPublication bool        `json:"autoPublication"`
	IsGov           bool        `json:"isGov"`
	Attributes      []Attribute `json:"attributes"`
}

type RevisionDetail struct {
	AttributeCode string `json:"attributeCode"`
	Value         string `json:"value"`
	Comment       string `json:"comment"`
}

type Status struct {
	Code            string           `json:"code"`
	Value           string           `json:"value"`
	NTIN            string           `json:"ntinCode,omitempty"`
	ProductURL      string           `json:"productUrl,omitempty"`
	Comment         string           `json:"comment,omitempty"`
	Reason          string           `json:"reason,omitempty"`
	RevisionDetails []RevisionDetail `json:"revisionDetails,omitempty"`
	PhotoModeration *struct {
		Score   int    `json:"score"`
		Comment string `json:"comment"`
	} `json:"photoModeration,omitempty"`
	NextAction *struct {
		Method      string `json:"method"`
		Endpoint    string `json:"endpoint"`
		Description string `json:"description"`
	} `json:"nextAction,omitempty"`
}

type Duplicate struct {
	OrderNumber int     `json:"orderNumber"`
	Name        string  `json:"name"`
	Brand       string  `json:"brand"`
	GTIN        string  `json:"gtin"`
	NTIN        string  `json:"ntin"`
	Similarity  float64 `json:"similarity"`
}

type UploadedFile struct {
	ID       int64  `json:"id"`
	Filename string `json:"filename"`
}

// AttributeInfo — описание базового атрибута; DictionaryCode — справочник его значений.
type AttributeInfo struct {
	Code           string          `json:"code"`
	NameRu         string          `json:"nameRu"`
	DataType       string          `json:"dataType"`
	IsRequired     bool            `json:"isRequired"`
	DictionaryCode string          `json:"dictionaryCode"`
	Attributes     []AttributeInfo `json:"attributes"`
}

type DictionaryItem struct {
	Code       string `json:"code"`
	Properties struct {
		NameRu string `json:"nameRu"`
		NameKk string `json:"nameKk"`
	} `json:"properties"`
}

type DictionaryPage struct {
	Content       []DictionaryItem `json:"content"`
	TotalElements int              `json:"totalElements"`
}

const requestsPath = "/portal/api/v1/products/requests"

func (c *Client) CreateRequest(ctx context.Context, body ProductRequest) (int64, error) {
	var out struct {
		ID int64 `json:"id"`
	}
	if err := c.do(ctx, http.MethodPost, requestsPath, body, &out); err != nil {
		return 0, err
	}
	if out.ID == 0 {
		return 0, &APIError{Status: http.StatusOK, Message: "в ответе нет id заявки"}
	}
	return out.ID, nil
}

func (c *Client) UpdateRequest(ctx context.Context, id int64, body ProductRequest) error {
	return c.do(ctx, http.MethodPut, requestPath(id, ""), body, nil)
}

func (c *Client) DeleteRequest(ctx context.Context, id int64) error {
	return c.do(ctx, http.MethodDelete, requestPath(id, ""), nil, nil)
}

func (c *Client) SendToModeration(ctx context.Context, id int64) error {
	return c.do(ctx, http.MethodPut, requestPath(id, "/moderation"), nil, nil)
}

func (c *Client) CancelRequest(ctx context.Context, id int64) error {
	return c.do(ctx, http.MethodPut, requestPath(id, "/cancel"), nil, nil)
}

func (c *Client) Publish(ctx context.Context, id int64) error {
	return c.do(ctx, http.MethodPut, requestPath(id, "/publish"), nil, nil)
}

// Status — статус заявки и сырой ответ (его показываем как есть, если появятся новые поля).
func (c *Client) Status(ctx context.Context, id int64) (Status, json.RawMessage, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, requestPath(id, "/status"), nil, &raw); err != nil {
		return Status{}, nil, err
	}
	var status Status
	if err := json.Unmarshal(raw, &status); err != nil {
		return Status{}, nil, &APIError{Status: http.StatusOK, Message: "ответ статуса не разобран"}
	}
	return status, raw, nil
}

// Duplicates — похожие карточки; Similarity — в процентах. Спецификация обещает проценты (97.2), а настоящий
// НКТ присылает долю (0.857, заявка 50246886, 2026-11-13) — доля ≤ 1 переводится в проценты.
// ponytail: совпадение ниже 1 % читается как доля; такие карточки НКТ в похожие не включает.
func (c *Client) Duplicates(ctx context.Context, id int64) ([]Duplicate, error) {
	var out []Duplicate
	if err := c.do(ctx, http.MethodGet, requestPath(id, "/duplicates"), nil, &out); err != nil {
		return nil, err
	}
	for i := range out {
		if out[i].Similarity <= 1 {
			out[i].Similarity *= 100
		}
	}
	return out, nil
}

// DuplicateDecision — CONTINUE (продолжить с новой карточкой) или USE_EXISTING с ntin выбранной карточки.
func (c *Client) DuplicateDecision(ctx context.Context, id int64, decision, ntin string) error {
	body := map[string]string{"decision": decision}
	if ntin != "" {
		body["ntin"] = ntin
	}
	return c.do(ctx, http.MethodPost, requestPath(id, "/duplicate-decision"), body, nil)
}

func (c *Client) ListRequests(ctx context.Context, status string, page, size int) (json.RawMessage, error) {
	query := url.Values{"page": {strconv.Itoa(page)}, "size": {strconv.Itoa(size)}}
	if status != "" {
		query.Set("status", status)
	}
	var raw json.RawMessage
	return raw, c.do(ctx, http.MethodGet, requestsPath+"?"+query.Encode(), nil, &raw)
}

func (c *Client) Attributes(ctx context.Context) ([]AttributeInfo, error) {
	var out []AttributeInfo
	return out, c.do(ctx, http.MethodGet, requestsPath+"/attributes", nil, &out)
}

func (c *Client) Dictionaries(ctx context.Context) (json.RawMessage, error) {
	var raw json.RawMessage
	return raw, c.do(ctx, http.MethodGet, "/portal/api/v1/dictionaries", nil, &raw)
}

func (c *Client) DictionaryItems(ctx context.Context, code string, page, size int) (DictionaryPage, error) {
	var out DictionaryPage
	path := fmt.Sprintf("/portal/api/v1/dictionaries/%s/items?page=%d&size=%d", url.PathEscape(code), page, size)
	return out, c.do(ctx, http.MethodGet, path, nil, &out)
}

// UploadPhoto — фото до 5 МБ в заявку; imageType — front, back и т. п.
func (c *Client) UploadPhoto(ctx context.Context, id int64, imageType, filename string, data []byte) (UploadedFile, error) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	part, err := form.CreateFormFile("file", filename)
	if err == nil {
		_, err = part.Write(data)
	}
	if err == nil {
		err = form.Close()
	}
	if err != nil {
		return UploadedFile{}, err
	}
	var out UploadedFile
	path := fmt.Sprintf("/portal/api/v1/storage/%d/upload?imageType=%s", id, url.QueryEscape(imageType))
	return out, c.send(ctx, http.MethodPost, path, form.FormDataContentType(), buf.Bytes(), &out)
}

func (c *Client) DeleteFile(ctx context.Context, id int64, filename string) error {
	return c.do(ctx, http.MethodDelete, fmt.Sprintf("/portal/api/v1/storage/%d/%s", id, url.PathEscape(filename)), nil, nil)
}

func requestPath(id int64, suffix string) string {
	return fmt.Sprintf("%s/%d%s", requestsPath, id, suffix)
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	var data []byte
	contentType := ""
	if body != nil {
		var err error
		if data, err = json.Marshal(body); err != nil {
			return err
		}
		contentType = "application/json"
	}
	return c.send(ctx, method, path, contentType, data, out)
}

func (c *Client) send(ctx context.Context, method, path, contentType string, body []byte, out any) error {
	if !c.Configured() {
		return ErrNotConfigured
	}
	repeatable := method != http.MethodPost
	delay := c.retryDelay
	for attempt := 1; ; attempt++ {
		if err := c.wait(ctx); err != nil {
			return err
		}
		retryAfter, err := c.once(ctx, method, path, contentType, body, out)
		var apiErr *APIError
		retry := errors.As(err, &apiErr) && (apiErr.Status == http.StatusTooManyRequests || repeatable && apiErr.Status >= 500) ||
			err != nil && repeatable && !errors.As(err, &apiErr) && ctx.Err() == nil
		if !retry || attempt == maxAttempts {
			return err
		}
		pause := max(delay, retryAfter)
		select {
		case <-time.After(pause):
		case <-ctx.Done():
			return ctx.Err()
		}
		delay *= 2
	}
}

// wait — троттлинг: следующий запрос не раньше чем через interval после предыдущего.
func (c *Client) wait(ctx context.Context) error {
	c.mu.Lock()
	now := time.Now()
	start := now
	if c.next.After(now) {
		start = c.next
	}
	c.next = start.Add(c.interval)
	c.mu.Unlock()
	select {
	case <-time.After(start.Sub(now)):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) once(ctx context.Context, method, path, contentType string, body []byte, out any) (time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("X-API-KEY", c.apiKey)
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		// Текст ошибки net/http содержит адрес, но не заголовки: ключ в него не попадает.
		return 0, fmt.Errorf("НКТ недоступен: %w", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return 0, fmt.Errorf("НКТ: ответ не прочитан: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		seconds, _ := strconv.Atoi(resp.Header.Get("Retry-After"))
		return time.Duration(seconds) * time.Second, apiError(resp.StatusCode, data)
	}
	if out == nil || len(bytes.TrimSpace(data)) == 0 {
		return 0, nil
	}
	if raw, ok := out.(*json.RawMessage); ok {
		*raw = append(json.RawMessage(nil), data...)
		return 0, nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return 0, &APIError{Status: resp.StatusCode, Message: "ответ не разобран"}
	}
	return 0, nil
}

func apiError(status int, data []byte) *APIError {
	var body struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if json.Unmarshal(data, &body) == nil && (body.Message != "" || body.Code != "") {
		return &APIError{Status: status, Code: body.Code, Message: body.Message}
	}
	text := []rune(strings.TrimSpace(string(data)))
	if len(text) > 500 {
		text = append(text[:500], '…')
	}
	return &APIError{Status: status, Message: string(text)}
}
