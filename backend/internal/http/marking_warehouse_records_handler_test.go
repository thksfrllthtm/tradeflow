package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

const warehousePath = "/api/marking/warehouse"

// recordsRepo — подделка части «records» склада: списание 5, снимок 1, накладная 7, коды «живой» и «списанный».
type recordsRepo struct {
	marking.WarehouseRepository
	empty bool
	ours  map[int64]bool
}

func recordsAt(day int) *time.Time { return new(time.Date(2001, 5, day, 0, 0, 0, 0, time.UTC)) }

func (r *recordsRepo) MarkingWriteoffs(context.Context, time.Time, time.Time) ([]repository.MarkingWriteoffRecord, error) {
	if r.empty {
		return nil, nil
	}
	return []repository.MarkingWriteoffRecord{{ID: 5, At: *recordsAt(3), FileID: 1, FileName: "Осень.xlsx", ClientName: "Клиент А", SourceRow: 14, RowNo: 13,
		RowBefore: repository.JSON(`{"cells":{"sizes":{"value":"42"}}}`), RowNow: repository.JSON(`{"cells":{"sizes":{"value":"43"}}}`), Reason: "edit", ByName: "Импортёр 1", CodeCount: 120,
		IssuedAt: recordsAt(1), LiveCodes: 121, LiveAt: recordsAt(4)}}, nil
}

func (r *recordsRepo) SetMarkingWriteoffOurs(_ context.Context, id int64, ours bool) error {
	if id != 5 {
		return repository.ErrNotFound
	}
	r.ours[id] = ours
	return nil
}

func (r *recordsRepo) MarkingWriteoffCodes(_ context.Context, id int64) (string, []repository.MarkingWrittenCode, error) {
	if id != 5 {
		return "", nil, repository.ErrNotFound
	}
	return "Осень.xlsx", []repository.MarkingWrittenCode{{Code: "0104", IssuedAt: *recordsAt(1), WrittenAt: *recordsAt(3)}}, nil
}

var recordsDeleted = repository.MarkingDeletedFile{ID: 1, FileID: 7, Name: "Туфли.xlsx", Sheet: "Заказ", ClientName: "Клиент А", ImporterName: "Импортёр 1", AuthorName: "Автор", FileCreatedAt: *recordsAt(1),
	RowCount: 1, CodeCount: 20, Stage: "received", WriteoffID: new(int64(9)), DeletedByName: "Админ", DeletedAt: *recordsAt(2)}

func (r *recordsRepo) MarkingDeletedFiles(context.Context, time.Time, time.Time) ([]repository.MarkingDeletedFile, error) {
	if r.empty {
		return nil, nil
	}
	return []repository.MarkingDeletedFile{recordsDeleted}, nil
}

func (r *recordsRepo) MarkingDeletedFile(_ context.Context, id int64) (repository.MarkingDeletedFile, error) {
	file := recordsDeleted
	file.TableRows = repository.JSON(`[{"sourceRow":5,"stage":"received","marks":20,"cells":{"name":{"value":"Туфли"},"totalPairs":{"value":"20"}}}]`)
	if id != file.ID {
		return file, repository.ErrNotFound
	}
	return file, nil
}

func (r *recordsRepo) MarkingRefusedBills(context.Context, time.Time, time.Time) ([]repository.MarkingRefusedBill, error) {
	if r.empty {
		return nil, nil
	}
	return []repository.MarkingRefusedBill{{Kind: "cargo", ID: 7, From: "Клиент А", To: "Логист 1", Status: "accepted", CodeCount: 300, DecidedAt: recordsAt(5),
		Items: []repository.MarkingShipmentItem{{FileID: 1, SourceRow: 5, Count: 300, Status: "accepted", Note: "Нет коробки 4", Missing: 20}}}}, nil
}

func (r *recordsRepo) MarkingBillRowsAfter(context.Context, string, time.Time, []int64) ([]repository.MarkingBillRow, error) {
	return []repository.MarkingBillRow{{BillID: 8, CreatedAt: *recordsAt(6), FileID: 1, SourceRow: 5}}, nil
}

func (r *recordsRepo) MarkingCodeTrail(_ context.Context, code string) (repository.MarkingCodeTrail, error) {
	trail := repository.MarkingCodeTrail{Code: code, FileID: 1, FileName: "Осень.xlsx", ClientName: "Клиент А", ImporterName: "Импортёр 1", SourceRow: 9, RowNo: 8, IssuedAt: *recordsAt(1)}
	switch code {
	case "живой+&":
		return trail, nil
	case "списанный":
		trail.Written, trail.WrittenAt, trail.WrittenBy, trail.Reason, trail.DeletedID = true, *recordsAt(2), "Админ", "deleted", 3
		return trail, nil
	}
	return trail, repository.ErrNotFound
}

func recordsServer(role string, repo *recordsRepo) *Server {
	server, _ := markingServer(role)
	server.warehouse = marking.NewWarehouse(repo)
	return server
}

// Формат ответов — договор с сайтом: имена полей и пустые списки.
func TestWarehouseRecordsFormat(t *testing.T) {
	server := recordsServer(repository.RoleAdmin, &recordsRepo{ours: map[int64]bool{}})
	const deleted = `"id":1,"fileId":7,"name":"Туфли.xlsx","sheet":"Заказ","client":"Клиент А","importer":"Импортёр 1","author":"Автор",` +
		`"createdAt":"2001-05-01T00:00:00Z","deletedAt":"2001-05-02T00:00:00Z","deletedBy":"Админ","rows":1,"codes":20,"stage":"received","writeoffId":9`
	const code = `"fileId":1,"fileName":"Осень.xlsx","deletedId":%d,"client":"Клиент А","sourceRow":9,"rowNo":8,"title":"",`
	const issued = `{"what":"issued","at":"2001-05-01T00:00:00Z","who":"Импортёр 1","billKind":"","billId":0,"note":""}`
	for path, want := range map[string]string{
		"/writeoffs?month=2001-05": `{"rows":[{"id":5,"at":"2001-05-03T00:00:00Z","fileId":1,"fileName":"Осень.xlsx","deletedId":0,"client":"Клиент А","sourceRow":14,"rowNo":13,"title":"р. 42","rowsCount":0,` +
			`"reason":"edit","by":"Импортёр 1","codes":120,"ours":false,"issuedAt":"2001-05-01T00:00:00Z","fields":[{"label":"Размерный ряд","before":"42","after":"43","changed":true}],` +
			`"instead":{"state":"issued","codes":121,"at":"2001-05-04T00:00:00Z"}}]}`,
		"/deleted":   `{"rows":[{` + deleted + `}]}`,
		"/deleted/1": `{` + deleted + `,"sentAt":null,"fields":[{"key":"name","label":"Наименование"},{"key":"totalPairs","label":"Итого пар"}],"lines":[{"no":1,"values":{"name":"Туфли","totalPairs":"20"},"pairs":20,"stage":"received","stageNote":"","marks":20,"applied":false}]}`,
		"/refusals?month=2001-05": `{"rows":[{"at":"2001-05-05T00:00:00Z","billKind":"cargo","billId":7,"from":"Клиент А","to":"Логист 1","what":"shortage","codes":20,"total":300,"reason":"Нет коробки 4",` +
			`"bySystem":false,"outcome":"resent","outcomeBillId":8,"outcomeAt":"2001-05-06T00:00:00Z"}]}`,
		"/code?code=%20%D0%B6%D0%B8%D0%B2%D0%BE%D0%B9%2B%26": `{"found":true,"code":"живой+\u0026","written":false,` + strings.Replace(code, "%d", "0", 1) + `"where":"clients","steps":[` + issued + `]}`,
		"/code?code=списанный": `{"found":true,"code":"списанный","written":true,` + strings.Replace(code, "%d", "3", 1) + `"where":"written","steps":[` + issued +
			`,{"what":"written","at":"2001-05-02T00:00:00Z","who":"Админ","billKind":"","billId":0,"note":"deleted"}]}`,
		"/code?code=нет": `{"found":false}`,
	} {
		if response := markingGet(server, warehousePath+path); response.Code != http.StatusOK || response.Body.String() != want {
			t.Errorf("%s: %d\n%s\nждали\n%s", path, response.Code, response.Body.String(), want)
		}
	}
	empty := recordsServer(repository.RoleAdmin, &recordsRepo{empty: true})
	for _, path := range []string{"/writeoffs", "/deleted", "/refusals"} {
		if response := markingGet(empty, warehousePath+path); response.Code != http.StatusOK || response.Body.String() != `{"rows":[]}` {
			t.Errorf("пусто %s: %d %s", path, response.Code, response.Body.String())
		}
	}

	response := markingGet(server, warehousePath+"/writeoffs/5/codes")
	if header := response.Header().Get("Content-Disposition"); response.Code != http.StatusOK || !strings.HasPrefix(response.Body.String(), "PK") || !strings.Contains(header, `filename="written-codes-5.xlsx"; filename*=UTF-8''%D0%9E`) {
		t.Errorf("Excel: %d %q", response.Code, header)
	}
}

// Кто платит: записывается присланное; неверные параметры — 400, чего нет (и записи 0) — 404.
func TestWarehouseRecordsErrors(t *testing.T) {
	repo := &recordsRepo{ours: map[int64]bool{}}
	server := recordsServer(repository.RoleAdmin, repo)
	for _, ours := range []bool{true, false} {
		body := map[bool]string{true: `{"ours":true}`, false: `{"ours":false}`}[ours]
		response := serveHandler(http.MethodPatch, "/w/:id", "/w/5", body, server.setWarehouseWriteoffOurs)
		if got, ok := repo.ours[5]; response.Code != http.StatusNoContent || !ok || got != ours {
			t.Errorf("%s: %d, записано %v", body, response.Code, repo.ours)
		}
	}
	for _, tc := range []struct {
		method, path, body string
		want               int
	}{
		{http.MethodPatch, "/writeoffs/6", `{"ours":true}`, http.StatusNotFound},
		{http.MethodPatch, "/writeoffs/0", `{"ours":true}`, http.StatusNotFound},
		{http.MethodPatch, "/writeoffs/x", `{"ours":true}`, http.StatusBadRequest},
		{http.MethodPatch, "/writeoffs/5", `{}`, http.StatusBadRequest},
		{http.MethodPatch, "/writeoffs/5", `{"ours":null}`, http.StatusBadRequest},
		{http.MethodPatch, "/writeoffs/5", `{"ours":"да"}`, http.StatusBadRequest},
		{http.MethodPatch, "/writeoffs/5", ``, http.StatusBadRequest},
		{http.MethodGet, "/writeoffs/6/codes", "", http.StatusNotFound},
		{http.MethodGet, "/writeoffs/0/codes", "", http.StatusNotFound},
		{http.MethodGet, "/deleted/2", "", http.StatusNotFound},
		{http.MethodGet, "/deleted/x", "", http.StatusBadRequest},
		{http.MethodGet, "/writeoffs?month=2001-5", "", http.StatusBadRequest},
		{http.MethodGet, "/deleted?month=2001-13", "", http.StatusBadRequest},
		{http.MethodGet, "/refusals?month=x", "", http.StatusBadRequest},
		{http.MethodGet, "/code", "", http.StatusBadRequest},
		{http.MethodGet, "/code?code=%20", "", http.StatusBadRequest},
	} {
		if response := markingSend(server, tc.method, warehousePath+tc.path, tc.body); response.Code != tc.want {
			t.Errorf("%s %s %s: %d %s", tc.method, tc.path, tc.body, response.Code, response.Body.String())
		}
	}
	if repo.ours[5] {
		t.Error("ошибочный запрос изменил запись")
	}
}

// Только администратор: остальным ролям — 403, без входа — 401, и ничего не меняется.
func TestWarehouseRecordsAdminOnly(t *testing.T) {
	routes := []struct{ method, path, body string }{
		{http.MethodGet, "/writeoffs", ""}, {http.MethodPatch, "/writeoffs/5", `{"ours":true}`}, {http.MethodGet, "/writeoffs/5/codes", ""},
		{http.MethodGet, "/deleted", ""}, {http.MethodGet, "/deleted/1", ""}, {http.MethodGet, "/refusals", ""}, {http.MethodGet, "/code?code=1", ""},
	}
	repo := &recordsRepo{ours: map[int64]bool{}}
	for _, role := range []string{repository.RoleImporter, repository.RoleClient, repository.RoleSupplier, repository.RoleCargo, repository.RoleInvoicer} {
		server := recordsServer(role, repo)
		for _, r := range routes {
			if response := markingSend(server, r.method, warehousePath+r.path, r.body); response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d", role, r.method, r.path, response.Code)
			}
		}
	}
	server := recordsServer(repository.RoleAdmin, repo)
	for _, r := range routes {
		request := httptest.NewRequest(r.method, warehousePath+r.path, strings.NewReader(r.body))
		if response := serveMarking(server, false, request); response.Code != http.StatusUnauthorized {
			t.Errorf("без входа %s %s: %d", r.method, r.path, response.Code)
		}
	}
	if len(repo.ours) != 0 {
		t.Errorf("запись изменена: %v", repo.ours)
	}
}
