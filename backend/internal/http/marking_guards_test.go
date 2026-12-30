package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// Статус, который удалил бы коды строки с отметкой «Коды нанесены», — 409 и импортёру заказа, и администратору, ничего не
// записано (и строкам без отметки из того же запроса); отметку сняли — статус меняется. Повторная выдача кодов не мешает.
func TestMarkingStagesAppliedRow(t *testing.T) {
	repo, id := shipmentOrder(t) // 5 и 6 нанесены, 7 отклонена
	o := newEditOrder(t, repo, id)
	// В тексте — порядковые номера, как на странице заказа: строки файла 5 и 6 — первая и вторая.
	const one, two = "Строка 1 отмечена «Коды нанесены»: сначала отметку нужно снять", "Строки 1, 2 отмечены «Коды нанесены»: сначала отметку нужно снять"
	for name, server := range map[string]*Server{"импортёр": o.importer, "администратор": as(repo, 5, repository.RoleAdmin)} {
		for _, stage := range []string{`"stage":"processing"`, `"stage":"rejected","note":"брак"`, `"stage":""`} {
			o.send(name+" "+stage, server, http.MethodPut, "/stages", `{"rows":[5],`+stage+`}`, http.StatusConflict, one)
			o.send(name+" две, "+stage, server, http.MethodPut, "/stages", `{"rows":[6,7,5],`+stage+`}`, http.StatusConflict, two)
		}
		o.send(name+", выдача", server, http.MethodPut, "/stages", `{"rows":[5],"stage":"received"}`, http.StatusOK, "")
		if row := storedRows(t, repo, id)[5]; !row.Applied || row.Marks != 6 {
			t.Fatalf("%s: после повторной выдачи %+v", name, row)
		}
	}
	decodeMarks(t, setApplied(o.client, id, 5, false))
	o.send("отметка снята", o.importer, http.MethodPut, "/stages", `{"rows":[5],"stage":"processing"}`, http.StatusOK, "")
	if len(rowCodeList(repo, id, 5)) != 0 || len(rowCodeList(repo, id, 6)) != 4 {
		t.Errorf("коды: строка 5 — %d, 6 — %d", len(rowCodeList(repo, id, 5)), len(rowCodeList(repo, id, 6)))
	}
}

// Заказ со строкой «Коды нанесены» не вернуть на доработку, а автору и не удалить — 409, ничего не записано; отметки сняли —
// можно. Администратор такой заказ удаляет: владельца кодов могли отключить, и снять отметку стало бы некому.
func TestMarkingReturnApplied(t *testing.T) {
	repo, id := markedOrder(t)
	applyRows(t, repo, id, 6)
	o, admin := newEditOrder(t, repo, id), as(repo, 5, repository.RoleAdmin)
	const message = "В заказе есть строки с отметкой «Коды нанесены»: "
	for name, server := range map[string]*Server{"импортёр": o.importer, "администратор": admin} {
		o.send("возврат, "+name, server, http.MethodPost, "/return", "", http.StatusConflict, message+"вернуть на доработку нельзя, пока отметку не сняли")
	}
	decodeMarks(t, setApplied(o.client, id, 6, false))
	o.send("возврат, отметка снята", o.importer, http.MethodPost, "/return", "", http.StatusOK, "")

	repo, id = markedOrder(t)
	applyRows(t, repo, id, 6)
	o, admin = newEditOrder(t, repo, id), as(repo, 5, repository.RoleAdmin)
	repo.files[id].CreatedBy = new(int64(2)) // заказ завёл импортёр: свой заказ он удаляет сам
	o.send("удаление автором", o.importer, http.MethodDelete, "", "", http.StatusConflict, message+"удалить заказ нельзя, пока отметку не сняли")
	if response := markingSend(admin, http.MethodDelete, markingPath(id), ""); !markingDone(response) || repo.files[id] != nil {
		t.Errorf("удаление администратором, отметка стоит: %d %s", response.Code, response.Body.String())
	}
}

// Коды заказа (строки, её файл и файл заказа): импортёру, который его ведёт, — все; другому — 403, а с кодами по накладной
// логистики, ждущей или принятой, — только они, чужая строка — 404; свободный заказ — 403. Логисту — его коды, пока импортёр
// их не принял. Владельцу и администратору — все.
func TestMarkingCodesHolder(t *testing.T) {
	const stranger, foreign = int64(12), "Коды заказа видит только импортёр, который его ведёт"
	repo, id := shipmentOrder(t)
	repo.users[stranger] = repository.User{ID: stranger, Name: "Третий импортёр", Role: repository.RoleImporter}
	importer, second, third := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter), as(repo, stranger, repository.RoleImporter)
	cargo, client, admin := as(repo, shipCargo, repository.RoleCargo), as(repo, 1, repository.RoleClient), as(repo, 5, repository.RoleAdmin)
	five, six := rowCodeList(repo, id, 5), rowCodeList(repo, id, 6)

	refused := func(name string, server *Server, code int, message string, rows ...int) {
		t.Helper()
		for _, row := range rows {
			n := strconv.Itoa(row)
			for _, path := range []string{"/marks/" + n, "/rows/" + n + "/codes.xlsx", "/codes.xlsx?rows=" + n} {
				if response := markingGet(server, markingPath(id)+path); response.Code != code || !strings.Contains(response.Body.String(), message) {
					t.Errorf("%s, %s: %d %.300s, ждали %d «%s»", name, path, response.Code, response.Body.String(), code, message)
				}
			}
		}
	}
	sees := func(name string, server *Server, row int, want []string) {
		t.Helper()
		if got := rowCodes(t, server, id, row); !slices.Equal(got, want) {
			t.Errorf("%s, строка %d: %v, ждали %v", name, row, got, want)
		}
		n := strconv.Itoa(row)
		for _, path := range []string{"/rows/" + n + "/codes.xlsx", "/codes.xlsx?rows=" + n} {
			text := fmt.Sprint(codesBook(t, markingGet(server, markingPath(id)+path)))
			for _, code := range rowCodeList(repo, id, row) {
				if strings.Contains(text, code) != slices.Contains(want, code) {
					t.Errorf("%s, %s: код %s — %v", name, path, code, !slices.Contains(want, code))
				}
			}
		}
	}
	whole := func(name string) {
		t.Helper()
		for who, server := range map[string]*Server{"ведёт": importer, "клиент": client, "администратор": admin} {
			sees(name+", "+who, server, 5, five)
			sees(name+", "+who, server, 6, six)
		}
	}
	whole("на складе клиента")
	refused("другой импортёр", second, http.StatusForbidden, foreign, 5, 6)

	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":4}]`)
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	refused("коды у логистики", second, http.StatusForbidden, foreign, 5)
	bill := shipToImporter(t, repo, id, 3, `[{"fileId":{file},"sourceRow":5,"count":2}]`)
	sees("накладная ждёт", second, 5, five[:2])
	refused("накладная ждёт, чужая строка", second, http.StatusNotFound, "Строка не найдена", 6)
	refused("накладная другому", third, http.StatusForbidden, foreign, 5, 6)
	sees("логист, импортёр ещё не принял", cargo, 5, five)

	if response := markingSend(second, http.MethodPost, importerShipmentPath(bill, "accept"), ""); response.Code != http.StatusOK {
		t.Fatalf("приёмка: %d %s", response.Code, response.Body.String())
	}
	sees("накладная принята", second, 5, five[:2])
	sees("логист, часть принята", cargo, 5, five[2:])
	sees("логист, строка его", cargo, 6, six)
	rest := shipToImporter(t, repo, id, 3, `[{"fileId":{file},"sourceRow":5,"count":4}]`)
	if response := markingSend(second, http.MethodPost, importerShipmentPath(rest, "accept"), ""); response.Code != http.StatusOK {
		t.Fatalf("приёмка: %d %s", response.Code, response.Body.String())
	}
	refused("логист, строку принял импортёр", cargo, http.StatusNotFound, "Строка не найдена", 5)
	if response := markingGet(cargo, markingPath(id)+"/codes.xlsx?rows=5,6"); response.Code != http.StatusNotFound {
		t.Errorf("логист, своя и принятая импортёром: %d", response.Code)
	}
	whole("у импортёра")

	repo.files[id].AssigneeID = nil
	refused("свободный заказ", importer, http.StatusForbidden, "Сначала возьмите заказ в работу", 5, 6)
	sees("свободный заказ, свои по накладной", second, 5, five)
}

// Пустое правило не сохраняется — 400, действует прежнее; сохранённое поверх другого оставляет прежнее в marking.rules.prev.
func TestMarkingRulesEmpty(t *testing.T) {
	server, repo := markingServer(repository.RoleImporter)
	put := func(rules marking.Rules) *httptest.ResponseRecorder {
		body, _ := json.Marshal(rules)
		return markingSend(server, http.MethodPut, "/api/marking/rules", string(body))
	}
	var rules marking.Rules
	if err := json.Unmarshal(markingGet(server, "/api/marking/rules").Body.Bytes(), &rules); err != nil {
		t.Fatal(err)
	}
	if response := put(rules); response.Code != http.StatusOK {
		t.Fatalf("первое сохранение: %d %s", response.Code, response.Body.String())
	}
	first := repo.settings["marking.rules"]
	if prev, ok := repo.settings["marking.rules.prev"]; ok {
		t.Errorf("прежнего правила не было, а копия есть: %s", prev)
	}
	for _, body := range []string{`{}`, `{"groups":[]}`, `{"groups":null}`} {
		response := markingSend(server, http.MethodPut, "/api/marking/rules", body)
		if response.Code != http.StatusBadRequest || errorField(response) != "rules" ||
			!strings.Contains(response.Body.String(), "В правиле нет ни одной строки: пустое правило сохранить нельзя") || repo.settings["marking.rules"] != first {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	rules.Groups = rules.Groups[:1]
	for range 2 { // повтор того же правила копию не затирает
		if response := put(rules); response.Code != http.StatusOK || repo.settings["marking.rules.prev"] != first || repo.settings["marking.rules"] == first {
			t.Errorf("прежнее правило: %d, копия %.100s", response.Code, repo.settings["marking.rules.prev"])
		}
	}
}

// Замечание проверки в поле, скрытом от владельца заказа («Наименование»), новой проверки не отменяет: он его не видит,
// меняет строку — отправить без проверки нельзя.
func TestMarkingHiddenRemarkNeedsCheck(t *testing.T) {
	const changed = "После проверки таблицу изменили: проверьте её ещё раз"
	repo, id := sentOrder(t)
	repo.files[id].SentCount = 0
	setCells(t, repo, id, "name", map[int]string{2: "Валенки женские"}) // нет в списке сайта — замечание
	o := newEditOrder(t, repo, id)
	edit := func(article string) {
		o.send("правка", o.client, http.MethodPut, "", strings.TrimSuffix(tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[2], "article", article) }), "}")+
			`,"changed":[2],"remarks":[]}`, http.StatusOK, "")
	}
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, `"remarks":[]`)
	if !strings.Contains(string(repo.files[id].Remarks), `"field":"name"`) {
		t.Fatalf("скрытого замечания нет: %s", repo.files[id].Remarks)
	}
	edit("NEW-1")
	o.send("отправка без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, changed)
	// Видимое замечание владелец разбирает правкой: новой проверки не нужно, как и раньше.
	useSlots(o.client, repo, &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: `{"items":[{"id":1,"field":"usage","text":"сезон?"}]}`}, &markingSlot{name: "second"})
	o.send("проверка, видимое замечание", o.client, http.MethodPost, "/check", "", http.StatusOK, "сезон?")
	edit("NEW-2")
	o.send("отправка после правки по замечанию", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
}

// Взять в работу и отказаться: заказ, которого импортёр не видит, — 404, как нет такого; видимый — прежние ответы.
func TestMarkingTakeReleaseUnseen(t *testing.T) {
	repo, orders := assigneeSetup(t)
	petr := as(repo, 3, repository.RoleImporter)
	for _, action := range []string{"/take", "/release"} {
		for name, id := range map[string]int64{"черновик клиента": orders.draft, "возвращён, ведёт другой": orders.returned, "черновик модератора": orders.moder, "нет": 999} {
			if response := markingSend(petr, http.MethodPost, markingPath(id)+action, ""); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") {
				t.Errorf("%s, %s: %d %s", action, name, response.Code, response.Body.String())
			}
		}
	}
	for action, want := range map[string]struct {
		code    int
		message string
	}{"/take": {http.StatusConflict, "Заказ уже взят или не на модерации"}, "/release": {http.StatusForbidden, "Заказ закреплён не за вами"}} {
		if response := markingSend(petr, http.MethodPost, markingPath(orders.mine)+action, ""); response.Code != want.code || !strings.Contains(response.Body.String(), want.message) {
			t.Errorf("%s, виден, ведёт другой: %d %s", action, response.Code, response.Body.String())
		}
	}
	if response := markingSend(petr, http.MethodPost, markingPath(orders.taken)+"/release", ""); !markingDone(response) || repo.files[orders.taken].AssigneeID != nil {
		t.Errorf("отказаться от своего: %d %s", response.Code, response.Body.String())
	}
}

// Просьба о строке, коды которой нанесены и отправлены: причина — отправка (снять отметку уже нельзя).
func TestMarkingRowEditShippedApplied(t *testing.T) {
	repo, id := shipmentOrder(t)
	o := newEditOrder(t, repo, id)
	o.send("нанесены", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusConflict, "Сначала снимите отметку «Коды нанесены»")
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":1}]`)
	o.send("нанесены и отправлены", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusConflict, "Коды строки уже отправлены: изменить её нельзя")
}

// Отклонённая строка: владелец просит, отзывает, получает отказ и просит снова; ему разрешили — причина отклонения видна, пока
// он исправляет, после отправки строка без статуса и получает коды. Забрали разрешение — строка снова просто отклонена.
func TestMarkingRejectedRowEdit(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.send("отклонили", o.importer, http.MethodPut, "/stages", `{"rows":[5],"stage":"rejected","note":"нет пар"}`, http.StatusOK, "")
	const request, decision = "/rows/5/edit-request", "/rows/5/edit-decision"
	rejected := func(name, edit string) {
		t.Helper()
		if row := storedRows(t, repo, id)[5]; row.Stage != marking.StageRejected || row.StageNote != "нет пар" || row.Edit != edit {
			t.Errorf("%s: %+v", name, row)
		}
		if row := o.view(o.client).row(5); row.Stage != marking.StageRejected || row.StageNote != "нет пар" {
			t.Errorf("%s: владельцу %+v", name, row)
		}
	}
	o.send("просьба", o.client, http.MethodPost, request, "", http.StatusOK, `"edit":"asked"`)
	rejected("просьба", marking.EditAsked)
	o.send("повтор", o.client, http.MethodPost, request, "", http.StatusConflict, "Просьба уже отправлена")
	o.send("отзыв", o.client, http.MethodDelete, request, "", http.StatusOK, "")
	rejected("отзыв", "")
	o.send("снова просьба", o.client, http.MethodPost, request, "", http.StatusOK, "")
	o.send("отказ", o.importer, http.MethodPost, decision, `{"allow":false,"note":"не исправить"}`, http.StatusOK, `"editNote":"не исправить"`)
	rejected("отказ", marking.EditRefused)

	o.openRow(5)
	rejected("разрешили", marking.EditOpen)
	o.send("просьба об открытой", o.client, http.MethodPost, request, "", http.StatusConflict, "Строка уже открыта для правки")
	o.send("забрали", o.importer, http.MethodDelete, decision, "", http.StatusOK, "")
	rejected("забрали", "")

	o.openRow(5)
	o.send("правка", o.client, http.MethodPut, "", tableBody(t, o.client, id, func(rows map[int]*marking.Row) { setValue(rows[5], "article", "NEW") }), http.StatusOK, "NEW")
	rejected("правка", marking.EditOpen)
	o.send("отправка без проверки", o.client, http.MethodPost, "/submit", "", http.StatusBadRequest, uncheckedOpen)
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	row := storedRows(t, repo, id)[5]
	if row.Stage != "" || row.StageNote != "" || row.Edit != "" || row.Cells["article"].Value != "NEW" || len(rowCodeList(repo, id, 6)) != 4 {
		t.Errorf("отправлена: %+v", row)
	}
	o.send("выдача", o.importer, http.MethodPut, "/stages", `{"rows":[5],"stage":"received"}`, http.StatusOK, "")
}

// Кто отмечает и отправляет коды заказа, созданного поставщиком, — «сам поставщик».
func TestMarkingActingSupplierText(t *testing.T) {
	repo, id := markedOrder(t)
	repo.users[1] = repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}
	response := setRowsApplied(as(repo, 5, repository.RoleAdmin), id, `[5]`, true)
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "Коды этого заказа отмечает и отправляет логистике сам поставщик") {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
}

// Возврат от импортёра кодов, которых ему не отправляли, — свой текст; решённых — прежний.
func TestMarkingRecallNeverSent(t *testing.T) {
	repo, id := shipmentOrder(t)
	ship(t, repo, id, `[{"fileId":{file},"sourceRow":5,"count":6},{"fileId":{file},"sourceRow":6,"count":4}]`)
	cargo, importer := as(repo, shipCargo, repository.RoleCargo), as(repo, shipImporter, repository.RoleImporter)
	decodeShipment(t, markingSend(cargo, http.MethodPost, shipmentPath(1, "accept"), ""), http.StatusOK)
	bill := shipToImporter(t, repo, id, shipImporter, `[{"fileId":{file},"sourceRow":5,"count":6}]`)
	if response := markingSend(importer, http.MethodPost, importerShipmentPath(bill, "accept"), ""); response.Code != http.StatusOK {
		t.Fatalf("приёмка: %d %s", response.Code, response.Body.String())
	}
	for row, message := range map[int]string{5: "Импортёр уже принял или отклонил эту передачу: обновите страницу", 6: "Эти коды импортёру не отправлены"} {
		response := markingSend(cargo, http.MethodPost, "/api/marking/importer-shipments/recall", fmt.Sprintf(`{"rows":[{"fileId":%d,"sourceRow":%d}]}`, id, row))
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), message) {
			t.Errorf("строка %d: %d %s, ждали 409 «%s»", row, response.Code, response.Body.String(), message)
		}
	}
}
