package marking

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// Текст клиента в CSV карго: значение, которое Excel выполнил бы как формулу, получает апостроф в начале.
func TestCSVText(t *testing.T) {
	for value, want := range map[string]string{
		"":             "",
		"Кроссовки 42": "Кроссовки 42",
		"A-15":         "A-15",
		"=1+1":         "'=1+1",
		"+77011234567": "'+77011234567",
		"-5":           "'-5",
		"@x":           "'@x",
		"\tfoo":        "'\tfoo",
		"\rfoo":        "'\rfoo",
	} {
		if got := csvText(value); got != want {
			t.Errorf("csvText(%q) = %q, ждали %q", value, got, want)
		}
	}
}

// keyFiles — передачи в памяти для ShipmentByKey и отправки (остальные методы FileRepository тесту не нужны): карго 6,
// заказ 1 клиента 1 открыт ему. inside не nil — CreateMarkingShipment сообщает в него, что вошёл, и ждёт release.
type keyFiles struct {
	FileRepository
	inside, release chan struct{}

	mu        sync.Mutex
	shipments []repository.MarkingShipment
}

func (r *keyFiles) UserByID(_ context.Context, id int64) (repository.User, error) {
	if id != 6 {
		return repository.User{}, repository.ErrNotFound
	}
	return repository.User{ID: id, Role: repository.RoleCargo}, nil
}

func (r *keyFiles) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	if id != 1 {
		return repository.MarkingFile{}, repository.ErrNotFound
	}
	client, opened := int64(1), time.Now()
	return repository.MarkingFile{ID: id, Name: "Заказ", CreatedBy: &client, MarksOpenedAt: &opened, TableRows: []byte("[]")}, nil
}

func (r *keyFiles) CreateMarkingShipment(_ context.Context, clientID, cargoID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if r.inside != nil {
		r.inside <- struct{}{}
		<-r.release
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	key := requestKey
	r.shipments = append(r.shipments, repository.MarkingShipment{ID: int64(len(r.shipments) + 1), ClientID: clientID, CargoID: cargoID,
		RequestKey: &key, Items: []byte(`[{"fileId":1,"sourceRow":5,"count":1}]`)})
	return int64(len(r.shipments)), nil
}

func (r *keyFiles) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if id < 1 || id > int64(len(r.shipments)) {
		return repository.MarkingShipment{}, repository.ErrNotFound
	}
	return r.shipments[id-1], nil
}

func (r *keyFiles) MarkingShipmentByKey(_ context.Context, clientID int64, key string) (repository.MarkingShipment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, shipment := range r.shipments {
		if shipment.ClientID == clientID && shipment.RequestKey != nil && *shipment.RequestKey == key {
			return shipment, nil
		}
	}
	return repository.MarkingShipment{}, repository.ErrNotFound
}

// Передача по ключу: своя — в виде для клиента (у удалённого карго cargoId 0), нет или чужая — ErrNotFound, ключ не
// по формату — ошибка проверки поля requestKey.
func TestShipmentByKey(t *testing.T) {
	own, foreign, gone := "own-1", "foreign_2", "gone"
	files := &keyFiles{shipments: []repository.MarkingShipment{
		{ID: 1, ClientID: 1, CargoID: 6, RequestKey: &own},
		{ID: 2, ClientID: 9, CargoID: 6, RequestKey: &foreign},
		{ID: 3, ClientID: 1, CargoID: 5, CargoDeleted: true, RequestKey: &gone},
	}}
	s := NewService(nil, files, nil, nil)
	for _, tc := range []struct {
		name, key string
		id, cargo int64
		err       error
	}{
		{"своя", own, 1, 6, nil},
		{"карго удалён", gone, 3, 0, nil},
		{"нет такой", "missing", 0, 0, repository.ErrNotFound},
		{"чужая", foreign, 0, 0, repository.ErrNotFound},
		{"пустой", "", 0, 0, errShipmentRequestKey},
		{"пробел", "a b", 0, 0, errShipmentRequestKey},
		{"кириллица", "ключ", 0, 0, errShipmentRequestKey},
		{"65 знаков", strings.Repeat("a", 65), 0, 0, errShipmentRequestKey},
	} {
		got, err := s.ShipmentByKey(t.Context(), 1, tc.key)
		if !errors.Is(err, tc.err) || got.ID != tc.id || got.CargoID != tc.cargo {
			t.Errorf("%s: %+v, %v", tc.name, got, err)
		}
	}
	var validation *service.ValidationError
	if _, err := s.ShipmentByKey(t.Context(), 1, "a/b"); !errors.As(err, &validation) || validation.Field != "requestKey" ||
		validation.Message != "Неверный ключ запроса: обновите страницу" {
		t.Errorf("неверный ключ: %v", err)
	}
}

type keyResult struct {
	shipment repository.MarkingShipment
	err      error
}

// byKey — ShipmentByKey в отдельной горутине: результат — в канал.
func byKey(ctx context.Context, s *Service, clientID int64, key string) <-chan keyResult {
	out := make(chan keyResult, 1)
	go func() {
		shipment, err := s.ShipmentByKey(ctx, clientID, key)
		out <- keyResult{shipment, err}
	}()
	return out
}

func returned(t *testing.T, name string, ch <-chan keyResult) keyResult {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(5 * time.Second):
		t.Fatalf("%s: не вернулся", name)
		return keyResult{}
	}
}

func notReturned(t *testing.T, name string, ch <-chan keyResult) {
	t.Helper()
	select {
	case r := <-ch:
		t.Fatalf("%s: вернулся до конца отправки: %+v", name, r)
	case <-time.After(50 * time.Millisecond):
	}
}

// Замок клиента: запрос по ключу во время отправки того же клиента ждёт её конца и находит созданную передачу; другой
// клиент не ждёт; отменённый во время ожидания — context.Canceled, замок после него работает.
func TestShipmentByKeyWaitsForShipment(t *testing.T) {
	files := &keyFiles{inside: make(chan struct{}), release: make(chan struct{})}
	s := NewService(nil, files, nil, nil)
	key := "k1"
	created := make(chan keyResult, 1)
	go func() {
		shipment, _, err := s.CreateShipment(context.Background(), 1, 6, &key, []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 1}})
		created <- keyResult{shipment, err}
	}()
	<-files.inside

	if r := returned(t, "другой клиент", byKey(t.Context(), s, 9, key)); !errors.Is(r.err, repository.ErrNotFound) {
		t.Errorf("другой клиент: %+v", r)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancelled := byKey(ctx, s, 1, key)
	notReturned(t, "отменяемый", cancelled)
	cancel()
	if r := returned(t, "отменённый", cancelled); !errors.Is(r.err, context.Canceled) {
		t.Errorf("отменённый: %+v", r)
	}

	waiting := byKey(t.Context(), s, 1, key)
	notReturned(t, "тот же клиент", waiting)
	close(files.release)
	first := returned(t, "отправка", created)
	if first.err != nil || first.shipment.ID != 1 {
		t.Fatalf("отправка: %+v", first)
	}
	if r := returned(t, "тот же клиент", waiting); r.err != nil || r.shipment.ID != first.shipment.ID {
		t.Errorf("тот же клиент после отправки: %+v", r)
	}
	if r := returned(t, "после всех", byKey(t.Context(), s, 1, key)); r.err != nil || r.shipment.ID != 1 {
		t.Errorf("после всех: %+v", r)
	}
}
