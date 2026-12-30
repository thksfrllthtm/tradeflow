package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// warehouseSummaryFake — запросы сводки склада; err — ответ базы.
type warehouseSummaryFake struct {
	marking.WarehouseRepository
	byImporter bool
	err        error
}

func (*warehouseSummaryFake) MarkingPlaces(context.Context) ([]repository.MarkingPlace, error) {
	return []repository.MarkingPlace{{Place: "cargo", Codes: 1900, Rows: 14, Bills: 3}}, nil
}
func (*warehouseSummaryFake) MarkingOpenOrders(context.Context) ([]repository.MarkingWarehouseOrder, error) {
	return nil, nil
}
func (*warehouseSummaryFake) MarkingSentOrders(context.Context, time.Time, time.Time) ([]repository.MarkingWarehouseOrder, error) {
	return nil, nil
}
func (f *warehouseSummaryFake) MarkingTotals(_ context.Context, byImporter bool, _, _ time.Time) ([]repository.MarkingTotal, error) {
	f.byImporter = byImporter
	return []repository.MarkingTotal{{ID: 12, Issued: 11200, Applied: 9800, Sent: 8600, Cargo: 8500, Importer: 7900, Circulated: 7100, Client: 6400, Written: 340, Ours: 220}}, nil
}
func (*warehouseSummaryFake) MarkingPeople(context.Context, []int64) ([]repository.MarkingPerson, error) {
	return []repository.MarkingPerson{{ID: 12, Name: "Клиент А", Role: repository.RoleClient}}, nil
}
func (f *warehouseSummaryFake) MarkingStuck(context.Context) ([]repository.MarkingStuck, error) {
	return []repository.MarkingStuck{{Kind: "unapplied", Client: "Клиент В", FileID: 5, FileName: "Сапоги зима.xlsx", Since: time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC), Codes: 700, Rows: 7, Turn: "Клиент В"}}, f.err
}

const (
	warehouseSummaryPath = "/api/marking/warehouse/summary"
	warehouseStuckPath   = "/api/marking/warehouse/stuck"
)

func warehouseSummaryServer(role string) (*Server, *warehouseSummaryFake) {
	server, _ := markingServer(role)
	fake := &warehouseSummaryFake{}
	server.warehouse = marking.NewWarehouse(fake)
	return server, fake
}

// Ответы — как договорено с сайтом; без month и by — текущий месяц и клиенты.
func TestWarehouseSummaryResponse(t *testing.T) {
	server, fake := warehouseSummaryServer(repository.RoleAdmin)
	places := `"places":[{"place":"moderation","codes":0,"rows":0,"orders":0},{"place":"clients","codes":0,"rows":0,"applied":0},{"place":"cargo","codes":1900,"rows":14,"bills":3},` +
		`{"place":"importers","codes":0,"rows":0,"waiting":0},{"place":"transit","codes":0,"rows":0,"bills":0},{"place":"client","codes":0,"rows":0}],` +
		`"rows":[{"id":12,"name":"Клиент А","role":"client","orders":0,"rows":0,"ordered":0,"issued":11200,"applied":9800,"sent":8600,"cargo":8500,"importer":7900,"circulated":7100,"client":6400,"written":340,"ours":220}]}`
	now := time.Now().In(time.FixedZone("UTC+5", 5*60*60)).Format("2006-01")
	for query, want := range map[string]struct {
		month      string
		byImporter bool
	}{"": {now, false}, "?month=&by=": {now, false}, "?month=2026-02&by=client": {"2026-02", false}, "?month=2026-02&by=importer": {"2026-02", true}} {
		response := markingGet(server, warehouseSummaryPath+query)
		if body := response.Body.String(); response.Code != http.StatusOK || body != `{"month":"`+want.month+`",`+places || fake.byImporter != want.byImporter {
			t.Errorf("%q: %d %s, импортёры %v", query, response.Code, body, fake.byImporter)
		}
	}
	for query, field := range map[string]string{"?month=2026-13": "month", "?month=12.2026": "month", "?by=cargo": "by"} {
		if response := markingGet(server, warehouseSummaryPath+query); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"`+field+`"`) {
			t.Errorf("%q: %d %s", query, response.Code, response.Body.String())
		}
	}
}

func TestWarehouseStuckResponse(t *testing.T) {
	server, fake := warehouseSummaryServer(repository.RoleAdmin)
	response := markingGet(server, warehouseStuckPath)
	prefix := `{"rows":[{"kind":"unapplied","client":"Клиент В","fileId":5,"fileName":"Сапоги зима.xlsx","billKind":"","billId":0,"rowNo":0,"since":"2020-01-02T03:04:05Z","codes":700,"rows":7,"turn":"Клиент В","turnNote":"","days":`
	if body := response.Body.String(); response.Code != http.StatusOK || !strings.HasPrefix(body, prefix) || !strings.HasSuffix(body, `,"limit":14}]}`) {
		t.Errorf("%d %s", response.Code, body)
	}
	fake.err = errors.New("база недоступна")
	if response := markingGet(server, warehouseStuckPath); response.Code != http.StatusInternalServerError {
		t.Errorf("ошибка базы: %d", response.Code)
	}
}

// Склад — только администратору: остальным 403, без входа 401.
func TestWarehouseSummaryAdminOnly(t *testing.T) {
	for _, path := range []string{warehouseSummaryPath, warehouseStuckPath} {
		for _, role := range []string{repository.RoleImporter, repository.RoleClient, repository.RoleSupplier, repository.RoleCargo, repository.RoleModerator, repository.RoleInvoicer} {
			server, _ := warehouseSummaryServer(role)
			if response := markingGet(server, path); response.Code != http.StatusForbidden {
				t.Errorf("%s, %s: %d", path, role, response.Code)
			}
		}
		server, _ := warehouseSummaryServer("")
		if response := serveMarking(server, false, httptest.NewRequest(http.MethodGet, path, nil)); response.Code != http.StatusUnauthorized {
			t.Errorf("%s без входа: %d", path, response.Code)
		}
	}
}
