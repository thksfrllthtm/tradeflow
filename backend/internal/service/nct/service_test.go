package nct

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// fakeStore — строки партии в памяти. Claim и Release повторяют условия SQL репозитория.
type fakeStore struct {
	mu       sync.Mutex
	company  string // компания партий; пусто — testCompany
	shoes    bool   // партии — обувь
	rows     map[int64]repository.NCTRow
	history  []string
	settings string
}

func (s *fakeStore) NCTRow(_ context.Context, id int64) (repository.NCTRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row, ok := s.rows[id]
	if !ok {
		return row, repository.ErrNotFound
	}
	return row, nil
}

// testCompany — компания партий в тестах, у неё есть ключ.
const testCompany = "357"

func oneCompany(client *Client) map[string]*Client { return map[string]*Client{testCompany: client} }

func (s *fakeStore) NCTBatch(_ context.Context, id int64) (repository.NCTBatch, error) {
	if s.company != "" {
		return repository.NCTBatch{ID: id, Company: s.company, Shoes: s.shoes}, nil
	}
	return repository.NCTBatch{ID: id, Company: testCompany, Shoes: s.shoes}, nil
}

func (s *fakeStore) ClaimNCTRow(_ context.Context, id int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	if row.RequestID != nil || row.Status != "draft" {
		return false, nil
	}
	row.Status, row.Error = "creating", ""
	s.rows[id] = row
	return true, nil
}

func (s *fakeStore) ReleaseNCTRow(_ context.Context, id int64, message string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	if row.RequestID != nil || row.Status != "creating" {
		return false, nil
	}
	row.Status, row.Error = "draft", message
	s.rows[id] = row
	return true, nil
}

func (s *fakeStore) RecreateNCTRow(_ context.Context, id int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	if row.Status != "rejected" || row.NTIN != "" || row.RequestID == nil {
		return false, nil
	}
	s.history = append(s.history, fmt.Sprintf("draft: прежняя заявка %d отклонена", *row.RequestID))
	row.Status, row.RequestID, row.Error = "draft", nil, ""
	s.rows[id] = row
	return true, nil
}

func (s *fakeStore) DetachNCTRequest(_ context.Context, id, requestID int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	if row.RequestID == nil || *row.RequestID != requestID {
		return false, nil
	}
	s.history = append(s.history, fmt.Sprintf("draft: заявка %d удалена в НКТ", requestID))
	row.Status, row.RequestID, row.Error = "draft", nil, ""
	s.rows[id] = row
	return true, nil
}

func (s *fakeStore) SaveNCTRequestID(_ context.Context, id, requestID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	row.RequestID, row.Status, row.Error = &requestID, "new", ""
	s.rows[id] = row
	s.history = append(s.history, "new")
	return nil
}

func (s *fakeStore) SetNCTRowError(_ context.Context, id int64, message string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := s.rows[id]
	row.Error = message
	s.rows[id] = row
	return nil
}

func (s *fakeStore) SaveNCTRowState(_ context.Context, row repository.NCTRow, comment string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rows[row.ID].Status != row.Status {
		s.history = append(s.history, row.Status+": "+comment)
	}
	s.rows[row.ID] = row
	return nil
}

func (s *fakeStore) NCTDictionaryLookup(_ context.Context, dictionary, value string) (repository.NCTDictionaryItem, error) {
	items := map[string]repository.NCTDictionaryItem{
		"country/китай": {Code: "CN", NameRu: "КИТАЙ"}, "measure_unit/штука": {Code: "796", NameRu: "Штука"},
		"measure_unit/пара (2 шт.)": {Code: "715", NameRu: "Пара (2 шт.)"},
	}
	item, ok := items[dictionary+"/"+strings.ToLower(value)]
	if !ok {
		return item, repository.ErrNotFound
	}
	return item, nil
}

// SetNCTRowsFields — как UPDATE репозитория: строки партии (ids пусто — все), которые можно править и где хоть одно
// значение другое; подтверждение ОКТРУ не меняется, ошибка стирается.
func (s *fakeStore) SetNCTRowsFields(_ context.Context, batchID int64, ids []int64, set repository.JSON) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var values map[string]string
	if err := json.Unmarshal(set, &values); err != nil {
		return 0, err
	}
	updated := int64(0)
	for id, row := range s.rows {
		if row.BatchID != batchID || !slices.Contains(repository.NCTEditableStatuses, row.Status) || (len(ids) > 0 && !slices.Contains(ids, id)) {
			continue
		}
		var fields map[string]string
		_ = json.Unmarshal(row.Fields, &fields)
		changed := false
		for key, value := range values {
			changed = changed || fields[key] != value
			fields[key] = value
		}
		if !changed {
			continue
		}
		row.Fields, _ = json.Marshal(fields)
		row.Error = ""
		s.rows[id] = row
		updated++
	}
	return updated, nil
}

func (s *fakeStore) Setting(context.Context, string) (string, error) { return s.settings, nil }

func confirmedRow(id int64) repository.NCTRow {
	fields, _ := json.Marshal(Fields{
		OKTRU: "1068-0010-0001-100042624", NameRu: "Сверло X", NameKk: "Сверло X", ShortNameRu: "Сверло X",
		Country: "Китай", MeasureUnit: "Штука", Quantity: "796", TNVED: "8207509000", Manufacturer: "X CO., LTD.",
	})
	return repository.NCTRow{ID: id, Status: "draft", Fields: fields, OKTRUConfirmed: true}
}

// fakeNCT — заглушка API НКТ: считает вызовы по методам.
type fakeNCT struct {
	creates, updates, moderations, deletes, cancels atomic.Int32
	createStatus                                    int
	mu                                              sync.Mutex
	calls                                           []string // порядок создания и отправки на модерацию
}

func (f *fakeNCT) call(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, name)
}

func (f *fakeNCT) handler(t *testing.T) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/products/requests"):
			f.creates.Add(1)
			f.call("create")
			if f.createStatus != 0 {
				w.WriteHeader(f.createStatus)
				w.Write([]byte(`{"code":"VALIDATION_ERROR","message":"Неверный ОКТРУ"}`))
				return
			}
			var body ProductRequest
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Attributes) == 0 {
				t.Errorf("тело заявки: %v", err)
			}
			w.Write([]byte(`{"id":4125}`))
		case r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "/moderation"):
			f.moderations.Add(1)
			f.call("moderate")
		case r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "/requests/4125"):
			f.updates.Add(1)
		case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/requests/4125"):
			f.deletes.Add(1)
		case r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "/cancel"):
			f.cancels.Add(1)
		default:
			t.Errorf("неожиданный запрос %s %s", r.Method, r.URL.Path)
		}
	}
}

func testService(t *testing.T, api *fakeNCT, rows ...repository.NCTRow) (*Service, *fakeStore) {
	st := &fakeStore{rows: map[int64]repository.NCTRow{}}
	for _, row := range rows {
		st.rows[row.ID] = row
	}
	return &Service{store: st, clients: oneCompany(testClient(t, api.handler(t)))}, st
}

// Единица в настройках — только из справочника НКТ и его написанием: опечатка не сохраняется.
func TestSettingsMeasureUnitFromDictionary(t *testing.T) {
	svc, _ := testService(t, &fakeNCT{})
	if name, err := svc.measureUnit(context.Background(), " штука "); err != nil || name != "Штука" {
		t.Fatalf("штука → %q, %v", name, err)
	}
	if _, err := svc.measureUnit(context.Background(), "Пра"); err == nil {
		t.Fatal("единицы «Пра» нет в справочнике — ожидалась ошибка")
	}
}

// Список единиц в настройках: написание из справочника, без повторов, единица по умолчанию — всегда в списке.
func TestCheckSettingsUnits(t *testing.T) {
	svc, _ := testService(t, &fakeNCT{})
	got, err := svc.checkSettings(context.Background(), Settings{MeasureUnit: "пара (2 шт.)", Units: []string{" штука", "Штука", ""}})
	if err != nil {
		t.Fatal(err)
	}
	if got.MeasureUnit != "Пара (2 шт.)" || !reflect.DeepEqual(got.Units, []string{"Штука", "Пара (2 шт.)"}) {
		t.Fatalf("единица %q, список %q", got.MeasureUnit, got.Units)
	}
	if _, err := svc.checkSettings(context.Background(), Settings{MeasureUnit: "Штука", Units: []string{"Штука", "Пра"}}); err == nil {
		t.Fatal("единицы «Пра» нет в справочнике — ожидалась ошибка")
	}
}

// «Создать заново»: отклонённая заявка без NTIN — строка снова черновик без заявки, поля и подтверждённый ОКТРУ
// на месте, номер прежней заявки — в истории. Другие статусы и отказ с найденной карточкой (NTIN есть) — нельзя.
func TestRecreateRejectedRow(t *testing.T) {
	requestID := int64(4125)
	rejected := confirmedRow(1)
	rejected.Status, rejected.RequestID, rejected.Error = "rejected", &requestID, "старая ошибка"
	withNTIN := confirmedRow(2)
	withNTIN.Status, withNTIN.RequestID, withNTIN.NTIN = "rejected", &requestID, "0200451949150"
	moderation := confirmedRow(3)
	moderation.Status, moderation.RequestID = "onModeration", &requestID
	svc, st := testService(t, &fakeNCT{}, rejected, withNTIN, moderation)

	if err := svc.Recreate(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	row := st.rows[1]
	if row.Status != "draft" || row.RequestID != nil || row.Error != "" || !row.OKTRUConfirmed || string(row.Fields) != string(rejected.Fields) {
		t.Fatalf("строка после «Создать заново»: %+v", row)
	}
	if len(st.history) == 0 || !strings.Contains(st.history[len(st.history)-1], "4125") {
		t.Fatalf("в истории нет прежней заявки: %v", st.history)
	}
	for _, id := range []int64{2, 3} {
		if err := svc.Recreate(context.Background(), id); err == nil {
			t.Errorf("строка %d (%s): «Создать заново» должно быть недоступно", id, st.rows[id].Status)
		}
	}
}

// Повторная отправка той же строки не создаёт вторую заявку: второй запуск обновляет созданную.
func TestSendRowIsIdempotent(t *testing.T) {
	api := &fakeNCT{}
	svc, st := testService(t, api, confirmedRow(1))
	ctx := context.Background()
	if err := svc.sendRow(ctx, 1); err != nil {
		t.Fatal(err)
	}
	row := st.rows[1]
	if row.RequestID == nil || *row.RequestID != 4125 || row.Status != "onModeration" {
		t.Fatalf("после отправки: %+v", row)
	}
	if err := svc.sendRow(ctx, 1); err != nil { // уже на модерации — ничего не делаем
		t.Fatal(err)
	}
	row.Status = "underRevision" // модератор вернул на доработку → повторная отправка обновляет заявку
	st.rows[1] = row
	if err := svc.sendRow(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if api.creates.Load() != 1 || api.updates.Load() != 1 || api.moderations.Load() != 2 {
		t.Fatalf("создано %d, обновлено %d, на модерацию %d", api.creates.Load(), api.updates.Load(), api.moderations.Load())
	}
}

// Одинаковые строки отправляются группой на месте первой из них: сначала черновики всех, потом все подряд на
// модерацию — пока НКТ не завёл карточку по первой (после этого такие же заявки отклоняются с её NTIN).
// Строки с другим наименованием — как раньше, по одной.
func TestSendRowsGroupsSameNames(t *testing.T) {
	api := &fakeNCT{}
	other := confirmedRow(2)
	other.Fields = repository.JSON(strings.ReplaceAll(string(other.Fields), "Сверло X", "Бита Y"))
	svc, st := testService(t, api, confirmedRow(1), other, confirmedRow(3))
	svc.sendRows(context.Background(), []int64{1, 2, 3})
	if got, want := strings.Join(api.calls, " "), "create create moderate moderate create moderate"; got != want {
		t.Fatalf("порядок запросов: получили %q, ждали %q", got, want)
	}
	for id, row := range st.rows {
		if row.Status != "onModeration" {
			t.Fatalf("строка %d: %+v", id, row)
		}
	}
}

// Одновременные запуски для одной строки создают одну заявку.
func TestSendRowConcurrentCreatesOnce(t *testing.T) {
	api := &fakeNCT{}
	svc, _ := testService(t, api, confirmedRow(1))
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = svc.sendRow(context.Background(), 1)
		}()
	}
	wg.Wait()
	if api.creates.Load() != 1 {
		t.Fatalf("создано заявок: %d", api.creates.Load())
	}
}

// 422 при создании: заявки нет, строка снова draft с текстом ошибки НКТ — можно исправить и отправить.
func TestSendRowDefiniteErrorReleasesRow(t *testing.T) {
	api := &fakeNCT{createStatus: http.StatusUnprocessableEntity}
	svc, st := testService(t, api, confirmedRow(1))
	if err := svc.sendRow(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	row := st.rows[1]
	if row.Status != "draft" || row.RequestID != nil || !strings.Contains(row.Error, "Неверный ОКТРУ") {
		t.Fatalf("%+v", row)
	}
}

// 500 при создании: заявка могла создаться — строка остаётся creating и повторно не отправляется.
func TestSendRowUnknownOutcomeBlocksResend(t *testing.T) {
	api := &fakeNCT{createStatus: http.StatusInternalServerError}
	svc, st := testService(t, api, confirmedRow(1))
	ctx := context.Background()
	_ = svc.sendRow(ctx, 1)
	_ = svc.sendRow(ctx, 1)
	if row := st.rows[1]; row.Status != "creating" || !strings.Contains(row.Error, "Сбросить") || api.creates.Load() != 1 {
		t.Fatalf("%+v, создано %d", row, api.creates.Load())
	}
	if err := svc.Reset(ctx, 1); err != nil || st.rows[1].Status != "draft" {
		t.Fatalf("сброс: %v, %+v", err, st.rows[1])
	}
}

// Партия компании без ключа НКТ: заявка не создаётся (чужим ключом тоже), строка — с ошибкой о ключе.
func TestSendRowNeedsCompanyKey(t *testing.T) {
	api := &fakeNCT{}
	svc, st := testService(t, api, confirmedRow(1))
	st.company = "Альфа"
	_ = svc.sendRow(context.Background(), 1)
	if api.creates.Load() != 0 || !strings.Contains(st.rows[1].Error, "NCT_API_KEY_Альфа") || st.rows[1].Status != "draft" {
		t.Fatalf("%+v", st.rows[1])
	}
}

// Партия без номера инвойса или от компании без ключа НКТ не создаётся — ещё до разбора файла.
func TestCreateBatchRequiresInvoiceNumberAndCompany(t *testing.T) {
	svc := &Service{clients: oneCompany(NewClient("k", "https://x", 1))}
	for _, tc := range []struct{ invoice, company, field string }{
		{"  ", testCompany, "invoiceNumber"},
		{strings.Repeat("1", 101), testCompany, "invoiceNumber"},
		{"INV-1", "", "company"},
		{"INV-1", "Альфа", "company"},
	} {
		_, err := svc.CreateBatch(context.Background(), 1, tc.company, tc.invoice, "a.xlsx", nil, Mapping{})
		var validation *service.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.field {
			t.Fatalf("%q/%q: %v", tc.invoice, tc.company, err)
		}
	}
	if _, err := (&Service{}).CreateBatch(context.Background(), 1, testCompany, "INV-1", "a.xlsx", nil, Mapping{}); err == nil || !strings.Contains(err.Error(), "NCT_API_KEY_") {
		t.Fatalf("без ключей: %v", err)
	}
	if invoice, company, err := svc.checkBatchInput("  INV  12 ", " 357 "); err != nil || invoice != "INV 12" || company != testCompany {
		t.Fatalf("%q %q %v", invoice, company, err)
	}
}

// Без страны заявка в НКТ не уходит (там 422 «Country of origin is required»): строка — с понятной ошибкой.
func TestSendRowRequiresCountry(t *testing.T) {
	api := &fakeNCT{}
	row := confirmedRow(1)
	var fields Fields
	_ = json.Unmarshal(row.Fields, &fields)
	fields.Country = " "
	row.Fields, _ = json.Marshal(fields)
	svc, st := testService(t, api, row)
	_ = svc.sendRow(context.Background(), 1)
	if api.creates.Load() != 0 || !strings.Contains(st.rows[1].Error, "страна") || st.rows[1].Status != "draft" {
		t.Fatalf("%+v", st.rows[1])
	}
}

// GTIN не из цифр (в ячейке инвойса было «нет» или «4.6E+12») в НКТ не уходит: строка — с понятной ошибкой.
func TestSendRowRejectsBadGTIN(t *testing.T) {
	api := &fakeNCT{}
	row := confirmedRow(1)
	var fields Fields
	_ = json.Unmarshal(row.Fields, &fields)
	fields.GTIN = "4.60701E+12"
	row.Fields, _ = json.Marshal(fields)
	svc, st := testService(t, api, row)
	_ = svc.sendRow(context.Background(), 1)
	if api.creates.Load() != 0 || !strings.Contains(st.rows[1].Error, "GTIN") || st.rows[1].Status != "draft" {
		t.Fatalf("%+v", st.rows[1])
	}
}

// Партия обуви: строка без GTIN в НКТ не уходит — у неё понятная ошибка; с GTIN та же строка отправляется. Повторная
// отправка (заявка уже есть, НКТ вернул на доработку) с очищенным или негодным GTIN заявку тоже не обновляет, и совет
// «очистите» обуви не даётся. У партии без отметки «обувь» строка без GTIN уходит как раньше (остальные тесты отправки).
func TestSendRowShoesNeedGTIN(t *testing.T) {
	api := &fakeNCT{}
	svc, st := testService(t, api, confirmedRow(1))
	st.shoes = true
	ctx := context.Background()
	_ = svc.sendRow(ctx, 1)
	if api.creates.Load() != 0 || !strings.Contains(st.rows[1].Error, "GTIN") || st.rows[1].Status != "draft" {
		t.Fatalf("без GTIN: создано заявок %d, строка %+v", api.creates.Load(), st.rows[1])
	}

	row := st.rows[1]
	var fields Fields
	_ = json.Unmarshal(row.Fields, &fields)
	fields.GTIN = "4607012345678"
	row.Fields, _ = json.Marshal(fields)
	row.Error = ""
	st.rows[1] = row
	if err := svc.sendRow(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if api.creates.Load() != 1 || st.rows[1].Status != "onModeration" {
		t.Fatalf("с GTIN: создано заявок %d, строка %+v", api.creates.Load(), st.rows[1])
	}

	for _, gtin := range []string{"", "нет"} {
		row = st.rows[1]
		fields.GTIN = gtin
		row.Fields, _ = json.Marshal(fields)
		row.Status, row.Error = "underRevision", ""
		st.rows[1] = row
		_ = svc.sendRow(ctx, 1)
		if got := st.rows[1]; api.updates.Load() != 0 || !strings.Contains(got.Error, "GTIN") || strings.Contains(got.Error, "очистите") || got.Status != "underRevision" {
			t.Fatalf("повторная отправка с GTIN %q: обновлено заявок %d, строка %+v", gtin, api.updates.Load(), got)
		}
	}
}

func TestSendRowRequiresConfirmedOKTRU(t *testing.T) {
	api := &fakeNCT{}
	row := confirmedRow(1)
	row.OKTRUConfirmed = false
	svc, st := testService(t, api, row)
	_ = svc.sendRow(context.Background(), 1)
	if api.creates.Load() != 0 || !strings.Contains(st.rows[1].Error, "ОКТРУ") {
		t.Fatalf("%+v", st.rows[1])
	}
}

func pollingRow(status string) repository.NCTRow {
	id := int64(4125)
	row := confirmedRow(1)
	row.RequestID, row.Status = &id, status
	return row
}

// statusAPI — заглушка опроса заявки; want — какое решение по похожим карточкам ждём (USE_EXISTING — с лучшей карточкой).
func statusAPI(t *testing.T, status string, duplicates string, decisions *atomic.Int32, want string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/status"):
			w.Write([]byte(status))
		case strings.HasSuffix(r.URL.Path, "/duplicates"):
			w.Write([]byte(duplicates))
		case strings.HasSuffix(r.URL.Path, "/duplicate-decision"):
			decisions.Add(1)
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["decision"] != want || want == "USE_EXISTING" && body["ntin"] != "0200289239164" || want == "CONTINUE" && body["ntin"] != "" {
				t.Errorf("решение %v", body)
			}
		default:
			t.Errorf("неожиданный запрос %s", r.URL.Path)
		}
	}
}

// Карточка уже существует: rejected с NTIN — NTIN записан, заявка завершена.
func TestPollRowExistingCardSavesNTIN(t *testing.T) {
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: pollingRow("onModeration")}}
	svc := &Service{store: st, clients: oneCompany(testClient(t, statusAPI(t,
		`{"code":"rejected","value":"Отклонено","comment":"Карточка уже существует","ntinCode":"0200121958529","productUrl":"https://nationalcatalog.kz/product/1"}`, "", nil, "")))}
	if err := svc.pollRow(context.Background(), st.rows[1]); err != nil {
		t.Fatal(err)
	}
	row := st.rows[1]
	if row.Status != "rejected" || row.NTIN != "0200121958529" || row.ProductURL == "" || len(st.history) != 1 {
		t.Fatalf("%+v %v", row, st.history)
	}
	// Сотруднику это не отказ: NTIN получен — строка показывается как «Выбран существующий». Отказ без NTIN — отказ.
	if got := rowView(row).Status; got != "existingProductSelected" {
		t.Fatalf("отказ с NTIN показан как %q", got)
	}
	row.NTIN = ""
	if got := rowView(row).Status; got != "rejected" {
		t.Fatalf("отказ без NTIN показан как %q", got)
	}
}

// Похожие карточки: автовыбор существующей выключен — заявка сама продолжается с новой карточкой (строке нужен
// свой NTIN), сотрудника не спрашиваем.
func TestPollRowDuplicatesContinueWithNewCard(t *testing.T) {
	var decisions atomic.Int32
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: pollingRow("onModeration")}}
	svc := &Service{store: st, clients: oneCompany(testClient(t, statusAPI(t,
		`{"code":"underRevision","reason":"Potential duplicate products found","nextAction":{"method":"GET","endpoint":"/gwp/portal/api/v1/products/requests/4125/duplicates"}}`,
		`[{"orderNumber":1,"name":"Сверло","ntin":"0200289239164","similarity":97.2}]`, &decisions, "CONTINUE")))}
	if err := svc.pollRow(context.Background(), st.rows[1]); err != nil {
		t.Fatal(err)
	}
	row := st.rows[1]
	if row.Status != "onModeration" || string(row.Duplicates) != "[]" || row.Error != "" || decisions.Load() != 1 {
		t.Fatalf("%+v, решений %d", row, decisions.Load())
	}
}

// Статус ещё просит выбрать похожую, а решение НКТ уже не принимает (422 «is not in DUPLICATE_REVIEW», заявка 50693719,
// 2026-11-18): строка продолжена с новой карточкой — без ошибки и без списка похожих.
func TestPollRowDuplicatesAlreadyDecided(t *testing.T) {
	var decisions atomic.Int32
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: pollingRow("underRevision")}}
	svc := &Service{store: st, clients: oneCompany(testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/status"):
			w.Write([]byte(`{"code":"underRevision","nextAction":{"endpoint":"/gwp/portal/api/v1/products/requests/4125/duplicates"}}`))
		case strings.HasSuffix(r.URL.Path, "/duplicates"):
			w.Write([]byte(`[{"ntin":"0200453375322","similarity":0.82}]`))
		case strings.HasSuffix(r.URL.Path, "/duplicate-decision"):
			decisions.Add(1)
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"Request 4125 is not in DUPLICATE_REVIEW (current=PASSED)"}`))
		}
	}))}
	if err := svc.pollRow(context.Background(), st.rows[1]); err != nil {
		t.Fatal(err)
	}
	if row := st.rows[1]; row.Status != "onModeration" || string(row.Duplicates) != "[]" || row.Error != "" || decisions.Load() != 1 {
		t.Fatalf("%+v, решений %d", row, decisions.Load())
	}
}

// Повторная отправка, а НКТ ждёт решения по похожим карточкам (422 «error.product.request.duplicate.review.required»,
// партия 357-78): продолжаем с новой карточкой, ошибки в строке нет.
func TestSendRowDuplicateReviewRequiredContinues(t *testing.T) {
	var decisions atomic.Int32
	row := pollingRow("underRevision")
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: row}}
	svc := &Service{store: st, clients: oneCompany(testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/moderation"):
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"error.product.request.duplicate.review.required"}`))
		case strings.HasSuffix(r.URL.Path, "/duplicate-decision"):
			decisions.Add(1)
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["decision"] != "CONTINUE" {
				t.Errorf("решение %v", body)
			}
		case r.Method == http.MethodPut: // обновление заявки
		default:
			t.Errorf("неожиданный запрос %s %s", r.Method, r.URL.Path)
		}
	}))}
	if err := svc.sendRow(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if got := st.rows[1]; got.Status != "onModeration" || got.Error != "" || decisions.Load() != 1 {
		t.Fatalf("%+v, решений %d", got, decisions.Load())
	}
}

// Повторная отправка, а заявка в НКТ уже в другом статусе (422 «Cannot edit request in current status: 'Rejected'»,
// «Transition not allowed…», «error.product.request.on.moderation»): вместо ошибки — настоящий статус из НКТ.
func TestSendRowWrongStatusRefreshes(t *testing.T) {
	for _, message := range []string{
		"Cannot edit request in current status: 'Rejected'",
		`Transition not allowed. Request must be in status: \"Cancelled, New, Returned for revision\"`,
		"error.product.request.on.moderation",
	} {
		st := &fakeStore{rows: map[int64]repository.NCTRow{1: pollingRow("underRevision")}}
		svc := &Service{store: st, clients: oneCompany(testClient(t, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/status") {
				w.Write([]byte(`{"code":"rejected","comment":"Карточка уже существует","ntinCode":"0200121958529"}`))
				return
			}
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"` + message + `"}`))
		}))}
		if err := svc.sendRow(context.Background(), 1); err != nil {
			t.Fatal(err)
		}
		if got := st.rows[1]; got.Status != "rejected" || got.NTIN != "0200121958529" || got.Error != "" {
			t.Fatalf("%s: %+v", message, got)
		}
	}
}

// Строка устарела: у нас она ждёт выбора похожей карточки, а в НКТ заявка уже выполнена (заявка 50537379, 2026-11-17:
// «is not in DUPLICATE_REVIEW (current=PASSED)»). Решение не проходит — вместо ошибки строка получает настоящий статус.
func TestDuplicateDecisionOnStaleRowRefreshesStatus(t *testing.T) {
	row := pollingRow("underRevision")
	row.Duplicates = repository.JSON(`[{"ntin":"0200289239164","similarity":85}]`)
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: row}}
	svc := &Service{store: st, pollKick: make(chan struct{}, 1), clients: oneCompany(testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/duplicate-decision"):
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"Request 4125 is not in DUPLICATE_REVIEW (current=PASSED)"}`))
		case strings.HasSuffix(r.URL.Path, "/status"):
			w.Write([]byte(`{"code":"completed","value":"Completed","ntinCode":"0200454580862","productUrl":"https://nationalcatalog.kz/product/52956289"}`))
		default:
			t.Errorf("неожиданный запрос %s", r.URL.Path)
		}
	}))}
	if err := svc.DuplicateDecision(context.Background(), 1, "CONTINUE", ""); err != nil {
		t.Fatal(err)
	}
	if got := st.rows[1]; got.Status != "completed" || got.NTIN != "0200454580862" || string(got.Duplicates) != "[]" {
		t.Fatalf("%+v", got)
	}
}

// Автовыбор по порогу: совпадение 97,2 % ≥ 95 % — выбрана существующая карточка.
func TestPollRowAutoDuplicateDecision(t *testing.T) {
	var decisions atomic.Int32
	st := &fakeStore{rows: map[int64]repository.NCTRow{1: pollingRow("onModeration")}, settings: `{"autoDuplicateThreshold":95}`}
	svc := &Service{store: st, clients: oneCompany(testClient(t, statusAPI(t,
		`{"code":"underRevision","nextAction":{"endpoint":"/gwp/portal/api/v1/products/requests/4125/duplicates"}}`,
		`[{"ntin":"0200000000001","similarity":80},{"ntin":"0200289239164","similarity":97.2}]`, &decisions, "USE_EXISTING")))}
	if err := svc.pollRow(context.Background(), st.rows[1]); err != nil {
		t.Fatal(err)
	}
	if decisions.Load() != 1 || st.rows[1].Status != "onModeration" {
		t.Fatalf("решений %d, статус %s", decisions.Load(), st.rows[1].Status)
	}
}

func TestParseRanking(t *testing.T) {
	pool := map[string]Candidate{
		"A": {Code: "A", Name: "Сверла"}, "B": {Code: "B", Name: "Буры"}, "C": {Code: "C", Name: "Фрезы"},
	}
	got, err := parseRanking("```json\n{\"candidates\":[{\"code\":\"B\",\"confidence\":40,\"reason\":\"ближе\"},{\"code\":\"Z\",\"confidence\":99},{\"code\":\"A\",\"confidence\":95,\"reason\":\"сверло\"}]}\n```", pool)
	if err != nil || len(got) != 2 || got[0].Code != "A" || got[0].Confidence != 95 || got[0].Source != "ai" || got[1].Code != "B" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestSearchWords(t *testing.T) {
	got := strings.Join(SearchWords("Сменная часть для ручного инструмента: Сверло 6 мм"), ",")
	if got != "сменная,часть,ручного,инструмента,сверло" {
		t.Fatalf("%s", got)
	}
}

// «Удалить заявку»: заявка на доработке удаляется в НКТ, строка — снова «Не отправлена» без заявки; на модерации
// удалить нельзя (в НКТ не уходит).
func TestDeleteRequestDetachesRow(t *testing.T) {
	api := &fakeNCT{}
	svc, st := testService(t, api, pollingRow("underRevision"))
	if err := svc.DeleteRequest(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if api.deletes.Load() != 1 || st.rows[1].Status != "draft" || st.rows[1].RequestID != nil {
		t.Fatalf("удалений %d, %+v", api.deletes.Load(), st.rows[1])
	}
	svc, st = testService(t, api, pollingRow("onModeration"))
	if err := svc.DeleteRequest(context.Background(), 1); err == nil || api.deletes.Load() != 1 || st.rows[1].Status != "onModeration" {
		t.Fatalf("на модерации: %v, удалений %d", err, api.deletes.Load())
	}
}

// «Отозвать»: заявка на модерации отзывается в НКТ и становится «Отозвано»; черновик отзывать нечего.
func TestCancelRequest(t *testing.T) {
	api := &fakeNCT{}
	svc, st := testService(t, api, pollingRow("onModeration"))
	if err := svc.Cancel(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if api.cancels.Load() != 1 || st.rows[1].Status != "cancelled" || len(st.history) != 1 {
		t.Fatalf("отзывов %d, %+v %v", api.cancels.Load(), st.rows[1], st.history)
	}
	svc, _ = testService(t, api, confirmedRow(1))
	if err := svc.Cancel(context.Background(), 1); err == nil || api.cancels.Load() != 1 {
		t.Fatalf("черновик: %v, отзывов %d", err, api.cancels.Load())
	}
}

// «Изменить для всех»: значение — по справочнику один раз («китай» → «КИТАЙ», единица — с кодом), меняются строки
// своей партии, которые можно править и где значение другое; подтверждение ОКТРУ остаётся. Строка чужой партии в
// выбранных не меняется; неизвестное значение — ошибка проверки, ничего не записано.
func TestSetRowsField(t *testing.T) {
	row := func(id, batchID int64, status, country string) repository.NCTRow {
		r := confirmedRow(id)
		r.BatchID, r.Status, r.Error = batchID, status, "прежняя ошибка"
		var fields Fields
		_ = json.Unmarshal(r.Fields, &fields)
		fields.Country = country
		r.Fields, _ = json.Marshal(fields)
		return r
	}
	svc, st := testService(t, &fakeNCT{}, row(1, 7, "draft", "Вьетнам"), row(2, 7, "underRevision", "КИТАЙ"),
		row(3, 7, "onModeration", "Вьетнам"), row(4, 8, "draft", "Вьетнам"))
	fieldsOf := func(id int64) Fields {
		var fields Fields
		_ = json.Unmarshal(st.rows[id].Fields, &fields)
		return fields
	}
	ctx := context.Background()

	if n, err := svc.SetRowsField(ctx, 7, []int64{1, 4}, "country", " китай "); err != nil || n != 1 {
		t.Fatalf("выбранные: %d, %v", n, err)
	}
	if f := fieldsOf(1); f.Country != "КИТАЙ" || f.OKTRU == "" || !st.rows[1].OKTRUConfirmed || st.rows[1].Error != "" {
		t.Errorf("строка 1: %+v, подтверждён %v, ошибка %q", f, st.rows[1].OKTRUConfirmed, st.rows[1].Error)
	}
	if fieldsOf(4).Country != "Вьетнам" || st.rows[4].Error == "" {
		t.Errorf("строка чужой партии изменена: %+v", st.rows[4])
	}

	if n, err := svc.SetRowsField(ctx, 7, nil, "measure_unit", "пара (2 шт.)"); err != nil || n != 2 {
		t.Fatalf("все строки: %d, %v", n, err)
	}
	if f := fieldsOf(2); f.MeasureUnit != "Пара (2 шт.)" || f.Quantity != "715" || f.Country != "КИТАЙ" {
		t.Errorf("строка 2: %+v", f)
	}
	if f := fieldsOf(3); f.MeasureUnit != "Штука" || f.Country != "Вьетнам" {
		t.Errorf("строка на модерации изменена: %+v", f)
	}

	for _, c := range []struct{ field, value string }{{"country", "Атлантида"}, {"measure_unit", "Пра"}, {"tnved", "1"}} {
		var validation *service.ValidationError
		if _, err := svc.SetRowsField(ctx, 7, nil, c.field, c.value); !errors.As(err, &validation) {
			t.Errorf("%s %q: ожидалась ошибка проверки, получено %v", c.field, c.value, err)
		}
	}
	if fieldsOf(1).Country != "КИТАЙ" {
		t.Errorf("после ошибки строка изменена: %+v", fieldsOf(1))
	}
}
