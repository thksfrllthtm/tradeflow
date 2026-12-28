package httpapi

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Импортёр при загрузке поставщиком и клиентом: без действующего импортёра — 400 до разбора файла; выбранный закрепляется
// за заказом, виден автору в файле и списке. Сам импортёр видит заказ только после отправки; возвращённый — только для
// чтения. Остальным поле не нужно и не действует.
func TestMarkingSupplierImporter(t *testing.T) {
	str := func(s string) *string { return &s }
	_, repo := markingServer(repository.RoleSupplier)
	repo.users[1] = repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}
	repo.users[6] = repository.User{ID: 6, Name: "Бывший", Role: repository.RoleImporter, DisabledAt: new(time.Now())}
	supplier := as(repo, 1, repository.RoleSupplier)
	for role, author := range map[string]*Server{repository.RoleSupplier: supplier, repository.RoleClient: as(repo, orderClient, repository.RoleClient)} {
		for _, importer := range []*string{nil, str(""), str("abc"), str("-1"), str("900"), str("6"), str("777")} {
			response := serveMarking(author, true, uploadWith(t, []byte("не excel"), "", str("900"), importer))
			if response.Code != http.StatusBadRequest || errorField(response) != "importerId" || !strings.Contains(response.Body.String(), "Выберите импортёра") || len(repo.files) != 0 {
				t.Errorf("%s, importerId %v: %d %s", role, importer, response.Code, response.Body.String())
			}
		}
	}
	created := decodeFile(t, serveMarking(supplier, true, uploadWith(t, twoSheetBook(t), "Sheet1", str("900"), str("901"))), http.StatusCreated)
	if !sameID(created.ImporterID, new(orderImporter)) || created.ImporterName != "Импортёр заказа" || !sameID(repo.files[created.ID].AssigneeID, new(orderImporter)) {
		t.Errorf("создан: импортёр %v %q", created.ImporterID, created.ImporterName)
	}
	if items := markingList(t, supplier); len(items) != 1 || !sameID(items[0].ImporterID, new(orderImporter)) || items[0].ImporterName != "Импортёр заказа" || items[0].Free {
		t.Errorf("список поставщика: %+v", items)
	}
	path, file := markingPath(created.ID), repo.files[created.ID]
	importer := as(repo, orderImporter, repository.RoleImporter)
	see := func(name string, listed, read, write int) {
		t.Helper()
		if items := markingList(t, importer); len(items) != listed {
			t.Errorf("%s: в списке импортёра %d", name, len(items))
		}
		if response := markingGet(importer, path); response.Code != read {
			t.Errorf("%s: чтение %d", name, response.Code)
		}
		if response := markingSend(importer, http.MethodPost, path+"/check", ""); response.Code != write {
			t.Errorf("%s: правка %d %s", name, response.Code, response.Body.String())
		}
	}
	see("не отправлен", 0, http.StatusNotFound, http.StatusNotFound)
	file.SentCount = file.RowCount
	see("отправлен", 1, http.StatusOK, http.StatusOK)
	file.SentCount, file.ReturnedAt = 0, new(time.Now())
	see("возвращён", 1, http.StatusOK, http.StatusConflict)

	// Клиент выбирает импортёра так же: заказ закреплён сразу, импортёр виден клиенту в файле и в списке, «свободен» — нет.
	client := as(repo, orderClient, repository.RoleClient)
	own := decodeFile(t, serveMarking(client, true, uploadWith(t, twoSheetBook(t), "Sheet1", nil, str("901"))), http.StatusCreated)
	if !sameID(own.ImporterID, new(orderImporter)) || own.ImporterName != "Импортёр заказа" || own.Free || !sameID(repo.files[own.ID].AssigneeID, new(orderImporter)) {
		t.Errorf("клиент создал: импортёр %v %q, free %v", own.ImporterID, own.ImporterName, own.Free)
	}
	repo.files[own.ID].SentCount = repo.files[own.ID].RowCount
	if sent := decodeFile(t, markingGet(client, markingPath(own.ID)), http.StatusOK); sent.Free || !sameID(sent.ImporterID, new(orderImporter)) {
		t.Errorf("клиент отправил: free %v, импортёр %v", sent.Free, sent.ImporterID)
	}
	if response := markingSend(client, http.MethodPost, markingPath(own.ID)+"/withdraw", ""); response.Code != http.StatusConflict {
		t.Errorf("клиент возвращает на правку заказ с импортёром: %d %s", response.Code, response.Body.String())
	}
	// Импортёр отказался — заказ свободен, и клиент снова может вернуть его на правку.
	if response := markingSend(importer, http.MethodPost, markingPath(own.ID)+"/release", ""); !markingDone(response) {
		t.Errorf("импортёр отказывается от заказа клиента: %d %s", response.Code, response.Body.String())
	}
	if freed := decodeFile(t, markingGet(client, markingPath(own.ID)), http.StatusOK); !freed.Free || freed.ImporterID != nil {
		t.Errorf("после отказа импортёра: free %v, импортёр %v", freed.Free, freed.ImporterID)
	}
	if response := markingSend(client, http.MethodPost, markingPath(own.ID)+"/withdraw", ""); !markingDone(response) {
		t.Errorf("клиент возвращает на правку свободный заказ: %d %s", response.Code, response.Body.String())
	}

	for role, user := range map[string]int64{repository.RoleModerator: 4, repository.RoleAdmin: 5, repository.RoleImporter: 902} {
		own := decodeFile(t, serveMarking(as(repo, user, role), true, uploadWith(t, twoSheetBook(t), "Sheet1", str("900"), str("901"))), http.StatusCreated)
		if repo.files[own.ID].AssigneeID != nil {
			t.Errorf("%s: импортёр из формы закреплён", role)
		}
	}
}

// supplierParsing — заказ поставщика 1 для клиента 900 с импортёром 901, который ещё разбирает ИИ; run — его фоновая часть.
func supplierParsing(t *testing.T) (repo *markingRepository, id int64, run func()) {
	t.Helper()
	_, repo = markingServer(repository.RoleSupplier)
	repo.users[1] = repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}
	supplier := as(repo, 1, repository.RoleSupplier)
	supplier.marking.Background = func(work func()) { run = work }
	created := decodeFile(t, serveMarking(supplier, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated)
	if run == nil || !repo.files[created.ID].Parsing {
		t.Fatal("разбор не в фоне")
	}
	return repo, created.ID, run
}

// Обрабатываемый заказ поставщика посторонним — 404 (не 409: он выдал бы, что заказ есть), в списке его нет: ни клиенту
// заказа, ни выбранному импортёру, ни остальным.
func TestMarkingParsingHidden(t *testing.T) {
	repo, id, _ := supplierParsing(t)
	for _, who := range []struct {
		name, role string
		user       int64
	}{
		{"клиент заказа", repository.RoleClient, orderClient}, {"импортёр заказа", repository.RoleImporter, orderImporter},
		{"другой импортёр", repository.RoleImporter, 902}, {"другой поставщик", repository.RoleSupplier, 77},
		{"модератор", repository.RoleModerator, 4}, {"логист", repository.RoleCargo, 78},
	} {
		server := as(repo, who.user, who.role)
		if items := markingList(t, server); len(items) != 0 {
			t.Errorf("%s: список %+v", who.name, items)
		}
		if response := markingGet(server, markingPath(id)); response.Code != http.StatusNotFound {
			t.Errorf("%s: чтение %d", who.name, response.Code)
		}
		if who.role == repository.RoleCargo {
			continue // правки логисту закрыты до проверки заказа — 403
		}
		for _, route := range [][2]string{{http.MethodPost, "/check"}, {http.MethodDelete, ""}} {
			if response := markingSend(server, route[0], markingPath(id)+route[1], ""); response.Code != http.StatusNotFound || repo.files[id] == nil {
				t.Errorf("%s: %s%s %d %s", who.name, route[0], route[1], response.Code, response.Body.String())
			}
		}
	}
}

// Заказ удалили, пока его разбирает ИИ: итог фона никуда не пишется, заказ не возвращается, исходника в хранилище нет.
func TestMarkingParsingDeleted(t *testing.T) {
	repo, id, run := supplierParsing(t)
	supplier := as(repo, 1, repository.RoleSupplier)
	if response := markingSend(supplier, http.MethodDelete, markingPath(id), ""); !markingDone(response) {
		t.Fatalf("удаление: %d %s", response.Code, response.Body.String())
	}
	run()
	if response := markingGet(supplier, markingPath(id)); response.Code != http.StatusNotFound || len(repo.files) != 0 {
		t.Errorf("после фона: %d, заказов %d", response.Code, len(repo.files))
	}
	if objects, err := repo.store.List(t.Context()); err != nil || len(objects) != 0 {
		t.Errorf("исходники: %v %v", objects, err)
	}
}

// Закрепление — тоже правка: пока заказ обрабатывается, администратору 409, импортёр заказа прежний.
func TestMarkingParsingKeepsAssignee(t *testing.T) {
	repo, id, _ := supplierParsing(t)
	repo.users[902] = repository.User{ID: 902, Name: "Другой", Role: repository.RoleImporter}
	admin := as(repo, 5, repository.RoleAdmin)
	for _, route := range []struct{ method, path, body string }{
		{http.MethodPut, "/assignee", `{"userId":902}`},
		{http.MethodPost, "/release", ""},
	} {
		repo.files[id].AssigneeID = new(orderImporter)
		response := markingSend(admin, route.method, markingPath(id)+route.path, route.body)
		if response.Code != http.StatusConflict || !sameID(repo.files[id].AssigneeID, new(orderImporter)) {
			t.Errorf("%s: %d %s, импортёр изменён: %v", route.path, response.Code, response.Body.String(), !sameID(repo.files[id].AssigneeID, new(orderImporter)))
		}
	}
}

// Ни разу не отправленный заказ его импортёру не виден — и отказаться от него (снять закрепление) нельзя: 404, выбранный
// поставщиком импортёр остаётся.
func TestMarkingUnsentImporterCannotRelease(t *testing.T) {
	repo, id, run := supplierParsing(t)
	run()
	response := markingSend(as(repo, orderImporter, repository.RoleImporter), http.MethodPost, markingPath(id)+"/release", "")
	if response.Code != http.StatusNotFound || !sameID(repo.files[id].AssigneeID, new(orderImporter)) {
		t.Errorf("%d %s, закрепление снято: %v", response.Code, response.Body.String(), repo.files[id].AssigneeID == nil)
	}
}

// Пока файл разбирает ИИ в фоне: заказ читается, любая правка — 409 всем, кто его ведёт, и администратору; чужому — как
// обычно 404; удалить можно. После перезапуска сервера заказ снова правится.
func TestMarkingParsingBlocksChanges(t *testing.T) {
	const message = "Файл ещё обрабатывается: дождитесь окончания"
	for role, user := range map[string]int64{repository.RoleAdmin: 5, repository.RoleClient: 1, repository.RoleSupplier: 1,
		repository.RoleModerator: 1, repository.RoleImporter: 1} {
		_, repo := markingServer(role)
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		path := markingPath(id)
		repo.files[id].Parsing = true
		server := as(repo, user, role)
		if items := markingList(t, server); len(items) != 1 || !items[0].Parsing {
			t.Errorf("%s: список %+v", role, items)
		}
		if response := markingGet(server, path); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"parsing":true`) {
			t.Errorf("%s: чтение %d", role, response.Code)
		}
		before := *repo.files[id]
		for _, route := range []struct{ method, path, body string }{
			{http.MethodPut, path, `{"sheet":"Sheet1","rows":` + ruleAskRow(t) + `}`},
			{http.MethodPost, path + "/sheet", `{"sheet":"Второй"}`},
			{http.MethodPost, path + "/check", ""},
			{http.MethodPost, path + "/submit", ""},
			{http.MethodPost, path + "/photo-kinds", ""},
			{http.MethodPost, path + "/photo-names", ""},
			{http.MethodPost, path + "/rules", ""},
			{http.MethodPut, path + "/client", `{"clientId":900}`},
			{http.MethodPut, path + "/stages", `{"rows":[2],"stage":"processing"}`},
		} {
			response := markingSend(server, route.method, route.path, route.body)
			if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), message) || !reflectEqualFile(before, *repo.files[id]) {
				t.Errorf("%s %s %s: %d %s", role, route.method, route.path, response.Code, response.Body.String())
			}
		}
		if response := markingSend(as(repo, 77, repository.RoleClient), http.MethodPost, path+"/check", ""); response.Code != http.StatusNotFound {
			t.Errorf("чужой: %d %s", response.Code, response.Body.String())
		}
		if err := server.marking.RecoverInterrupted(t.Context()); err != nil || repo.files[id].Parsing {
			t.Errorf("перезапуск: %v, parsing %v", err, repo.files[id].Parsing)
		}
		if response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
			t.Errorf("%s: после перезапуска %d %s", role, response.Code, response.Body.String())
		}
		repo.files[id].Parsing = true
		if response := markingSend(server, http.MethodDelete, path, ""); !markingDone(response) || len(repo.files) != 0 {
			t.Errorf("%s: удаление %d %s", role, response.Code, response.Body.String())
		}
	}
}
