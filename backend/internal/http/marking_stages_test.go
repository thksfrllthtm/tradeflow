package httpapi

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// stagesRowsJSON — строки 5 (6 пар) и 6 (4 пары) из checkRowsJSON и строка 7 — такая же, но без «Итого пар»;
// «Наименование» вписано (незаполненной строке коды не выдаются).
func stagesRowsJSON(t *testing.T) string {
	t.Helper()
	return namedRows(t, fullRows(t, strings.TrimSuffix(checkRowsJSON, "]")+`,{"sourceRow":7,"cells":{"brand":{"value":"BONAVI","status":"ok"},`+
		`"kind":{"value":"Босоножки","status":"ok"},"usage":{"value":"Повседневная обувь","status":"ok"},"sizes":{"value":"36-1","status":"ok"},"article":{"value":"A1","status":"ok"},`+checkSiteJSON+`}}]`))
}

// readyForCodes — заказы подготовлены к выдаче кодов, как это сделал бы импортёр: «Наименование» вписано, «Заполнить по
// правилу» нажато, на вопросы столбцов правила отвечено вручную.
func readyForCodes(t *testing.T, repo *markingRepository, ids ...int64) {
	t.Helper()
	for _, id := range ids {
		repo.files[id].TableRows = repository.JSON(namedRows(t, string(repo.files[id].TableRows)))
		rulesApplied(repo, id)
		view := decodeMarks(t, markingGet(as(repo, 5, repository.RoleAdmin), markingPath(id)))
		var rows []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
			t.Fatal(err)
		}
		for i, row := range view.Rows {
			for _, key := range []string{"document", "producer", "kpved", "tnved", "gpc"} {
				if row.Cells[key].Status == marking.StatusAsk {
					rows[i].Cells[key] = marking.Cell{Value: "вручную", Status: marking.StatusFixed, By: marking.ByHuman}
				}
			}
		}
		encoded, err := json.Marshal(rows)
		if err != nil {
			t.Fatal(err)
		}
		repo.files[id].TableRows = encoded
	}
}

// namedRows — строки raw, где в пустое «Наименование» вписано «Сандалии» из списка сайта (как вписал бы импортёр).
func namedRows(t *testing.T, raw string) string {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Cells["name"].Value == "" {
			row.Cells["name"] = marking.Cell{Value: "Сандалии", Status: marking.StatusFixed, By: marking.ByHuman}
		}
	}
	out, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// stagesPairs — stagesRowsJSON, где «Итого пар» строк — pairs (номер строки → значение ячейки).
func stagesPairs(t *testing.T, pairs map[int]string) string {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal([]byte(stagesRowsJSON(t)), &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if value, ok := pairs[row.SourceRow]; ok {
			row.Cells["totalPairs"] = marking.Cell{Value: value, Status: marking.StatusOK}
		}
	}
	encoded, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

func stagesPut(server *Server, id int64, body string) *httptest.ResponseRecorder {
	return markingSend(server, http.MethodPut, markingPath(id)+"/stages", body)
}

// storedRows — сохранённые строки заказа по номеру строки файла.
func storedRows(t *testing.T, repo *markingRepository, id int64) map[int]marking.Row {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	out := map[int]marking.Row{}
	for _, row := range rows {
		out[row.SourceRow] = row
	}
	return out
}

// rowCodes — коды строки через GET /marks/:row (200 и всегда массив).
func rowCodes(t *testing.T, server *Server, id int64, row int) []string {
	t.Helper()
	response := markingGet(server, markingPath(id)+"/marks/"+strconv.Itoa(row))
	var body struct {
		Codes []string `json:"codes"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Codes == nil {
		t.Fatalf("коды строки %d: %d %s", row, response.Code, response.Body.String())
	}
	return body.Codes
}

// stageCounts — счётчики этапов заказа в списке: на обработке, получено, отклонено.
func stageCounts(t *testing.T, server *Server, id int64) [3]int {
	t.Helper()
	for _, item := range markingList(t, server) {
		if item.ID == id {
			return [3]int{item.Processing, item.Received, item.Rejected}
		}
	}
	t.Fatalf("заказа %d нет в списке", id)
	return [3]int{}
}

// Права на статусы строк (роль — после доступа к файлу, как у правки заказа): клиент на своём черновике и модератор на
// своём — 403, клиент на своём отправленном — 409, модератор на чужом — 404; импортер на чужом свободном — 403, на
// закреплённом, но возвращённом клиенту — 409, на заказе другого импортера (отправленном или нет) и на заказе клиента,
// закреплённом за другим импортером, — 403, на закреплённом отправленном и своём неотправленном — 200;
// администратор — любой отправленный, неотправленный заказ клиента — 409.
func TestMarkingStagesAccess(t *testing.T) {
	repo, o := assigneeSetup(t)
	body := `{"rows":[2],"stage":"processing"}`
	const other = "Заказ ведёт другой импортер: только просмотр"
	// Собственный отправленный заказ импортера 3.
	otherSent := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	repo.files[otherSent].CreatedBy, repo.files[otherSent].SentCount = new(int64(3)), 1
	for _, tc := range []struct {
		name    string
		server  *Server
		id      int64
		code    int
		message string
	}{
		{"клиент, черновик", as(repo, 1, repository.RoleClient), o.draft, http.StatusForbidden, "Статусы строк ставит импортер или администратор"},
		{"клиент, отправленный", as(repo, 1, repository.RoleClient), o.free, http.StatusConflict, "Заказ на модерации: изменения недоступны"},
		{"модератор, свой", as(repo, 4, repository.RoleModerator), o.moder, http.StatusForbidden, "Статусы строк ставит импортер или администратор"},
		{"модератор, чужой", as(repo, 4, repository.RoleModerator), o.free, http.StatusNotFound, "Файл не найден"},
		{"импортер, чужой свободный", as(repo, 2, repository.RoleImporter), o.free, http.StatusForbidden, "Сначала возьмите заказ в работу"},
		{"импортер, возвращён клиенту", as(repo, 2, repository.RoleImporter), o.returned, http.StatusConflict, "Заказ на доработке у клиента"},
		{"администратор, черновик клиента", as(repo, 5, repository.RoleAdmin), o.draft, http.StatusConflict, "Заказ не отправлен на модерацию"},
		{"импортер, неотправленный заказ другого импортера", as(repo, 2, repository.RoleImporter), o.other, http.StatusForbidden, other},
		{"импортер, отправленный заказ другого импортера", as(repo, 2, repository.RoleImporter), otherSent, http.StatusForbidden, other},
		{"импортер, заказ клиента закреплён за другим", as(repo, 3, repository.RoleImporter), o.mine, http.StatusForbidden, other},
	} {
		before := *repo.files[tc.id]
		if response := stagesPut(tc.server, tc.id, body); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[tc.id]) {
			t.Errorf("%s: заказ изменён", tc.name)
		}
	}
	for _, tc := range []struct {
		name   string
		server *Server
		id     int64
	}{
		{"импортер, закреплён и отправлен", as(repo, 2, repository.RoleImporter), o.mine},
		{"импортер, свой неотправленный", as(repo, 2, repository.RoleImporter), o.own},
		{"администратор, отправленный", as(repo, 5, repository.RoleAdmin), o.free},
	} {
		response := stagesPut(tc.server, tc.id, body)
		if decodeFile(t, response, http.StatusOK); storedRows(t, repo, tc.id)[2].Stage != marking.StageProcessing || repo.files[tc.id].ProcessingCount != 1 {
			t.Errorf("%s: %s", tc.name, response.Body.String())
		}
	}
	// Коды строки неотправленного заказа клиента импортер не видит, как и сам заказ.
	if response := markingGet(as(repo, 2, repository.RoleImporter), markingPath(o.draft)+"/marks/2"); response.Code != http.StatusNotFound {
		t.Errorf("импортер, коды черновика клиента: %d %s", response.Code, response.Body.String())
	}
}

// Коды — только заполненной строке (с кодами она закрыта: дозаполнить уже не выйдет). Вопрос в любой ячейке, пустое
// «Наименование» или обязательное поле, неразобранное замечание проверки: по rows — 400 с причиной, ничего не записано,
// по all строка пропускается. Вопрос столбца правила — тоже; без «Заполнить по правилу» коды не выдаются никому.
func TestMarkingStagesAsk(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	table := repo.files[id].TableRows
	// change — исходная таблица, где ячейка key строки 5 изменена edit.
	change := func(key string, edit func(cell *marking.Cell)) {
		t.Helper()
		var rows []marking.Row
		if err := json.Unmarshal(table, &rows); err != nil {
			t.Fatal(err)
		}
		cell := rows[0].Cells[key]
		edit(&cell)
		rows[0].Cells[key] = cell
		repo.files[id].TableRows, _ = json.Marshal(rows)
	}
	ask := func(key string) { change(key, func(cell *marking.Cell) { cell.Status = marking.StatusAsk }) }
	refused := func(name string, id int64, rows, want string) {
		t.Helper()
		before := *repo.files[id]
		response := stagesPut(server, id, `{"rows":`+rows+`,"stage":"received"}`)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), want) ||
			!reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != 0 {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	for key, title := range map[string]string{"article": "Артикул", "sizes": "Размерный ряд", "boxes": "Количество коробок",
		"pairsPerBox": "Количество пар в одной коробке", "totalPairs": "Итого пар", "color": "Цвет", "name": "Наименование"} {
		ask(key)
		refused(key, id, "[6,5]", "В строке 5 файла есть вопрос в поле «"+title+"»: сначала ответьте на него")
	}
	blank := func(key string) func() { return func() { change(key, func(cell *marking.Cell) { cell.Value = " " }) } }
	for key, title := range map[string]string{"name": "Наименование", "article": "Артикул", "color": "Цвет"} {
		blank(key)()
		refused(key+" пусто", id, "[6,5]", "В строке 5 файла не заполнено поле «"+title+"»: сначала заполните его")
	}
	// Каждое обязательное поле сайта: пустое — отказ (поле, по которому считается правило, даёт вопрос правила — тоже отказ).
	for _, key := range []string{"brand", "article", "color", "kind", "child", "gender", "usage", "upper", "lining", "sole", "sizes"} {
		blank(key)()
		refused(key+" пусто, обязательное", id, "[6,5]", "В строке 5 файла ")
	}
	for _, value := range []string{" ", "0", "12 пар"} {
		change("totalPairs", func(cell *marking.Cell) { cell.Value = value })
		refused("итого пар «"+value+"»", id, "[6,5]", "В строке 5 файла в поле «Итого пар» нужно число от 1")
	}
	remark := repository.JSON(`[{"rows":[5],"field":"usage","text":"сезон?","byPhoto":false}]`)
	remarked := func() { repo.files[id].TableRows, repo.files[id].Remarks = table, remark }
	remarked()
	refused("замечание проверки", id, "[6,5]", "В строке 5 файла есть неразобранное замечание проверки: сначала разберите его")
	for name, edit := range map[string]func(){"без наименования": blank("name"), "вопрос в цвете": func() { ask("color") },
		"пустой артикул": blank("article"), "замечание проверки": remarked} {
		repo.files[id].Remarks = repository.JSON("[]")
		edit()
		repo.codes = nil
		decodeFile(t, stagesPut(server, id, `{"all":true,"stage":"received"}`), http.StatusOK)
		if rows := storedRows(t, repo, id); rows[5].Stage != "" || rows[5].Marks != 0 || rows[6].Marks != 4 || len(repo.codes) != 4 {
			t.Errorf("все, %s: %+v %+v", name, rows[5], rows[6])
		}
	}
	repo.files[id].Remarks = repository.JSON("[]")
	// setStored — ячейка key строки row в сохранённой таблице заказа (статус и коды строки прежние).
	setStored := func(id int64, row int, key string, cell marking.Cell) {
		t.Helper()
		var rows []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			if r.SourceRow == row {
				r.Cells[key] = cell
			}
		}
		repo.files[id].TableRows, _ = json.Marshal(rows)
	}
	// Строка уже с кодами (выданы раньше) и с вопросом: среди отмеченных она пропускается без отказа, её коды прежние.
	repo.codes, repo.files[id].TableRows = nil, table
	decodeFile(t, stagesPut(server, id, `{"rows":[5],"stage":"received"}`), http.StatusOK)
	codes := rowCodes(t, server, id, 5)
	// Замечание общее для строки с кодами и строки без них: строке без кодов — отказ, коды первой прежние.
	repo.files[id].Remarks = repository.JSON(`[{"rows":[5,6],"field":"usage","text":"сезон?","byPhoto":false}]`)
	if response := stagesPut(server, id, `{"rows":[5,6],"stage":"received"}`); response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "В строке 6 файла есть неразобранное замечание проверки") || len(repo.codes) != 6 {
		t.Errorf("замечание на строку с кодами и без: %d %s, кодов %d", response.Code, response.Body.String(), len(repo.codes))
	}
	repo.files[id].Remarks = repository.JSON("[]")
	setStored(id, 5, "color", marking.Cell{Value: "Черный", Status: marking.StatusAsk})
	if decodeFile(t, stagesPut(server, id, `{"rows":[5,6],"stage":"received"}`), http.StatusOK); len(repo.codes) != 10 || !slices.Equal(rowCodes(t, server, id, 5), codes) {
		t.Errorf("строка с кодами и вопросом среди отмеченных: кодов %d", len(repo.codes))
	}
	// Столбцы правила заполнены, а сочетания «Кожа» + «Валенки» в правиле нет — вопрос правила: отмеченной строке —
	// отказ, «всем» её пропускает (выдавать нечего).
	repo.codes = nil
	ruled := addFile(t, repo, "заказ.xlsx", namedRows(t, ruleAskRow(t)), "")
	rulesApplied(repo, ruled)
	refused("вопрос правила", ruled, "[2]", "В строке 2 файла есть вопрос в поле «Категория (КП ВЭД)»: сначала ответьте на него")
	if response := stagesPut(server, ruled, `{"all":true,"stage":"received"}`); response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "Нет строк для выдачи кодов") || len(repo.codes) != 0 {
		t.Errorf("вопрос правила, все: %d %s", response.Code, response.Body.String())
	}
	// «Заполнить по правилу» не нажато (столбцы правила пустые, вопросов в них ещё нет) — коды не выдаются никому.
	repo.files[ruled].RulesAppliedAt = nil
	for _, body := range []string{`{"rows":[2],"stage":"received"}`, `{"all":true,"stage":"received"}`} {
		before := *repo.files[ruled]
		if response := stagesPut(server, ruled, body); response.Code != http.StatusBadRequest ||
			!strings.Contains(response.Body.String(), "Сначала нажмите «Заполнить по правилу»") || !reflectEqualFile(before, *repo.files[ruled]) || len(repo.codes) != 0 {
			t.Errorf("правило не заполнено, %s: %d %s", body, response.Code, response.Body.String())
		}
	}
	// Вопросы считаются по текущему правилу, а не по базе: в базе остался старый вопрос столбца правила, по правилу его
	// нет — коды выдаются, ячейка в базе прежняя (пересчитанное не сохраняется).
	repo.codes, repo.files[id].TableRows = nil, table
	setStored(id, 5, "kpved", marking.Cell{Status: marking.StatusAsk, Note: "старый вопрос"})
	if decodeFile(t, stagesPut(server, id, `{"rows":[5],"stage":"received"}`), http.StatusOK); len(repo.codes) != 6 ||
		storedRows(t, repo, id)[5].Cells["kpved"].Note != "старый вопрос" {
		t.Errorf("старый вопрос правила в базе: кодов %d, в базе %+v", len(repo.codes), storedRows(t, repo, id)[5].Cells["kpved"])
	}
}

// Выдача кодов и статусы: проверки входа — 400 без записи; received по all пропускает отклонённые, уже получившие и
// строки без «Итого пар», по rows такая строка — 400, по all без единого кода — 400; кодов — «Итого пар», все разные,
// повторная выдача их не меняет;
// снятие статуса, processing и rejected у получившей коды строки удаляют её коды; счётчики в списке — по статусам.
// Проверка после статусов не устаревает, checked_count не меняется.
func TestMarkingStages(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	server = withChecker(server, repo)
	id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	if response := markingSend(server, http.MethodPost, markingPath(id)+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	checked, prints := repo.files[id].CheckedCount, string(repo.files[id].CheckedRows)

	long := strings.Repeat("я", 501)
	for body, want := range map[string]string{
		`{"rows":[5],"stage":"done"}`:                           "Неизвестный статус строки",
		`{"all":true,"stage":"processing"}`:                     "Всем строкам сразу можно только выдать коды",
		`{"rows":[],"stage":"processing"}`:                      "Выберите строки",
		`{"rows":[99],"stage":"processing"}`:                    "Строки 99 нет в таблице",
		`{"rows":[5],"stage":"rejected"}`:                       "Укажите причину отклонения",
		`{"rows":[5],"stage":"rejected","note":" "}`:            "Укажите причину отклонения",
		`{"rows":[5],"stage":"rejected","note":"` + long + `"}`: "Причина длиннее 500 знаков",
		`{"rows":[5,7],"stage":"received"}`:                     "В строке 7 файла в поле «Итого пар» нужно число от 1",
		`не JSON`:                                               "Не удалось прочитать статусы строк",
	} {
		before := *repo.files[id]
		if response := stagesPut(server, id, body); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), want) {
			t.Errorf("%.40s: %d %s", body, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) || len(repo.codes) != 0 {
			t.Errorf("%.40s: записано", body)
		}
	}
	// Причина ровно 500 знаков — можно (знаки, а не байты).
	if response := stagesPut(server, id, `{"rows":[6],"stage":"rejected","note":"`+strings.Repeat("я", 500)+`"}`); response.Code != http.StatusOK {
		t.Fatalf("500 знаков: %d %s", response.Code, response.Body.String())
	}
	response := stagesPut(server, id, `{"rows":[6,6],"stage":"rejected","note":"  нет фото  "}`)
	decodeFile(t, response, http.StatusOK)
	if row := storedRows(t, repo, id)[6]; row.Stage != marking.StageRejected || row.StageNote != "нет фото" || !strings.Contains(response.Body.String(), `"stageNote":"нет фото"`) {
		t.Errorf("отклонение: %+v", row)
	}

	// Все: строка 5 получает 6 кодов, отклонённая 6 и строка 7 без «Итого пар» — без изменений.
	response = stagesPut(server, id, `{"all":true,"stage":"received","note":"не нужна"}`)
	decodeFile(t, response, http.StatusOK)
	rows := storedRows(t, repo, id)
	if rows[5].Stage != marking.StageReceived || rows[5].Marks != 6 || rows[5].StageNote != "" || rows[6].Stage != marking.StageRejected || rows[7].Stage != "" ||
		!strings.Contains(response.Body.String(), `"marks":6`) {
		t.Errorf("все: %+v %+v %+v", rows[5], rows[6], rows[7])
	}
	first := rowCodes(t, server, id, 5)
	if len(first) != 6 || len(rowCodes(t, server, id, 6)) != 0 || len(rowCodes(t, server, id, 7)) != 0 {
		t.Fatalf("коды: %v", first)
	}
	gtin := first[0][2:16]
	for _, code := range first {
		if len(code) != 31 || !strings.HasPrefix(code, "01"+gtin+"21") {
			t.Errorf("код %q", code)
		}
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 1, 1} {
		t.Errorf("счётчики после выдачи: %v", counts)
	}
	// Повторно всем: выдавать некому (5 получила, 6 отклонена, у 7 нет «Итого пар») — 400, коды те же, ничего не записано.
	before := *repo.files[id]
	if response := stagesPut(server, id, `{"all":true,"stage":"received"}`); response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "Нет строк для выдачи кодов") || !slices.Equal(rowCodes(t, server, id, 5), first) ||
		!reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("повторная выдача: %d %s", response.Code, response.Body.String())
	}
	// По rows отклонённая строка получает коды, полученная 5 — снова без изменений.
	if response := stagesPut(server, id, `{"rows":[5,6,5],"stage":"received"}`); response.Code != http.StatusOK {
		t.Fatalf("выдача по строкам: %d %s", response.Code, response.Body.String())
	}
	second := rowCodes(t, server, id, 6)
	all := append(slices.Clone(first), second...)
	slices.Sort(all)
	if len(second) != 4 || !slices.Equal(rowCodes(t, server, id, 5), first) || len(slices.Compact(all)) != 10 || second[0][2:16] == gtin {
		t.Errorf("строка 6: %v", second)
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 2, 0} {
		t.Errorf("счётчики: %v", counts)
	}
	// processing, rejected и снятие статуса у получивших коды удаляют их коды.
	for _, tc := range []struct {
		body   string
		row    int
		stage  string
		counts [3]int
	}{
		{`{"rows":[6],"stage":"processing","note":"лишнее"}`, 6, marking.StageProcessing, [3]int{1, 1, 0}},
		{`{"rows":[5],"stage":""}`, 5, "", [3]int{1, 0, 0}},
		{`{"rows":[5],"stage":"received"}`, 5, marking.StageReceived, [3]int{1, 1, 0}},
		{`{"rows":[5],"stage":"rejected","note":"брак"}`, 5, marking.StageRejected, [3]int{1, 0, 1}},
	} {
		if response := stagesPut(server, id, tc.body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", tc.body, response.Code, response.Body.String())
		}
		row := storedRows(t, repo, id)[tc.row]
		marks := len(rowCodes(t, server, id, tc.row))
		if row.Stage != tc.stage || tc.stage == marking.StageReceived && (marks != 6 || row.Marks != 6) || tc.stage != marking.StageReceived && (marks != 0 || row.Marks != 0) ||
			tc.stage != marking.StageRejected && row.StageNote != "" {
			t.Errorf("%s: %+v, кодов %d", tc.body, row, marks)
		}
		if counts := stageCounts(t, server, id); counts != tc.counts {
			t.Errorf("%s: счётчики %v", tc.body, counts)
		}
	}
	if len(repo.codes) != 0 {
		t.Errorf("остались коды: %d", len(repo.codes))
	}
	// Статусы — не правка строк: проверка не устарела, проверенных строк столько же, отпечатки те же.
	opened := decodeFile(t, markingGet(server, markingPath(id)), http.StatusOK)
	if opened.Check == nil || opened.Check.Stale || repo.files[id].CheckedCount != checked || string(repo.files[id].CheckedRows) != prints {
		t.Errorf("проверка после статусов: %+v, проверено %d → %d", opened.Check, checked, repo.files[id].CheckedCount)
	}
}

// Сохранение таблицы статусы не меняет: клиент со stage и marks в теле их не записывает; сотрудник со старой копией
// таблицы (без статусов) их не стирает; строка с кодами, удалённая из таблицы, — без кодов, счётчики пересчитаны.
func TestMarkingStagesNotSavedWithTable(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	repo.users[1] = repository.User{ID: 1, Name: "Клиент", Role: repository.RoleClient}
	table := stagesRowsJSON(t)
	id := addFile(t, repo, "заказ.xlsx", table, "")
	readyForCodes(t, repo, id)
	var forged []marking.Row
	if err := json.Unmarshal([]byte(table), &forged); err != nil {
		t.Fatal(err)
	}
	forged[0].Stage, forged[0].Marks, forged[1].Stage, forged[1].StageNote = marking.StageReceived, 6, marking.StageRejected, "сам"
	encoded, _ := json.Marshal(forged)
	client := as(repo, 1, repository.RoleClient)
	if response := markingSend(client, http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":`+string(encoded)+`}`); response.Code != http.StatusOK ||
		strings.Contains(response.Body.String(), `"stage"`) {
		t.Fatalf("клиент: %d %s", response.Code, response.Body.String())
	}
	for _, row := range storedRows(t, repo, id) {
		if row.Stage != "" || row.StageNote != "" || row.Marks != 0 {
			t.Errorf("клиент записал статус: %+v", row)
		}
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 0, 0} {
		t.Errorf("счётчики после клиента: %v", counts)
	}

	repo.files[id].SentCount = 3
	for _, body := range []string{`{"rows":[5,6],"stage":"received"}`, `{"rows":[7],"stage":"rejected","note":"нет пар"}`} {
		if response := stagesPut(server, id, body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	if response := markingSend(server, http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":`+table+`}`); response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"marks":6`) {
		t.Fatalf("старая копия: %d %s", response.Code, response.Body.String())
	}
	rows := storedRows(t, repo, id)
	if rows[5].Marks != 6 || rows[6].Marks != 4 || rows[7].Stage != marking.StageRejected || rows[7].StageNote != "нет пар" || len(repo.codes) != 10 {
		t.Errorf("старая копия стёрла статусы: %+v %+v %+v", rows[5], rows[6], rows[7])
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 2, 1} {
		t.Errorf("счётчики после старой копии: %v", counts)
	}

	// Строка 5 с кодами из таблицы не удаляется; сняли «Получена» (коды удалены) — удаляется, у строки 6 коды остались.
	var kept []marking.Row
	json.Unmarshal([]byte(table), &kept)
	encoded, _ = json.Marshal(kept[1:])
	without := `{"sheet":"Sheet1","rows":` + string(encoded) + `}`
	if response := markingSend(server, http.MethodPut, markingPath(id), without); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Строка 5 файла: коды уже выданы") || len(repo.codes) != 10 || len(storedRows(t, repo, id)) != 3 {
		t.Fatalf("удаление строки с кодами: %d %s", response.Code, response.Body.String())
	}
	if response := stagesPut(server, id, `{"rows":[5],"stage":""}`); response.Code != http.StatusOK {
		t.Fatalf("снятие статуса: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(server, http.MethodPut, markingPath(id), without); response.Code != http.StatusOK {
		t.Fatalf("удаление строки: %d %s", response.Code, response.Body.String())
	}
	if len(rowCodes(t, server, id, 5)) != 0 || len(rowCodes(t, server, id, 6)) != 4 || len(repo.codes) != 4 {
		t.Errorf("коды после удаления строки: %d", len(repo.codes))
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 1, 1} {
		t.Errorf("счётчики после удаления строки: %v", counts)
	}
}

// Номер коробки: выдаётся при первой выдаче кодов по порядку строк таблицы (не запроса), только строкам без номера;
// снятие статуса и повторная выдача его не меняют, сохранение таблицы (старая копия или подделка) не трогает.
func TestMarkingBoxNo(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	table := stagesPairs(t, map[int]string{7: "2"})
	id := addFile(t, repo, "заказ.xlsx", table, "")
	readyForCodes(t, repo, id)
	boxes := func(name string, want [3]int64) {
		t.Helper()
		rows := storedRows(t, repo, id)
		if got := [3]int64{rows[5].BoxNo, rows[6].BoxNo, rows[7].BoxNo}; got != want {
			t.Errorf("%s: номера %v, ждали %v", name, got, want)
		}
	}
	put := func(body string) string {
		t.Helper()
		response := stagesPut(server, id, body)
		decodeFile(t, response, http.StatusOK)
		return response.Body.String()
	}
	if body := put(`{"rows":[7,5],"stage":"received"}`); !strings.Contains(body, `"boxNo":15271`) {
		t.Errorf("номера нет в ответе: %s", body)
	}
	boxes("выдача 7 и 5", [3]int64{15271, 0, 15272})
	put(`{"rows":[6],"stage":"processing"}`)
	boxes("на обработке", [3]int64{15271, 0, 15272})
	put(`{"all":true,"stage":"received"}`)
	boxes("выдача всем", [3]int64{15271, 15273, 15272})
	put(`{"rows":[5],"stage":""}`)
	put(`{"rows":[7],"stage":"rejected","note":"брак"}`)
	boxes("снятие и отклонение", [3]int64{15271, 15273, 15272})
	put(`{"rows":[5,7],"stage":"received"}`)
	boxes("повторная выдача", [3]int64{15271, 15273, 15272})
	if repo.boxNo != 15273 {
		t.Errorf("лишние номера: последний %d", repo.boxNo)
	}

	var forged []marking.Row
	if err := json.Unmarshal([]byte(table), &forged); err != nil {
		t.Fatal(err)
	}
	forged[0].BoxNo = 1
	encoded, _ := json.Marshal(forged)
	for name, rows := range map[string]string{"старая копия": table, "подделка": string(encoded)} {
		if response := markingSend(server, http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":`+rows+`}`); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", name, response.Code, response.Body.String())
		}
		boxes(name, [3]int64{15271, 15273, 15272})
	}
}

// Повторная отправка статусов строк не меняет: полученная остаётся, отклонённая, которую владелец не менял, — отклонена с той
// же причиной; возврат и отзыв статусы тоже не трогают.
func TestMarkingStagesSubmit(t *testing.T) {
	repo, id := sentOrder(t)
	readyForCodes(t, repo, id)
	admin := as(repo, 5, repository.RoleAdmin)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	path := markingPath(id)
	stage := func(body string) {
		t.Helper()
		if response := stagesPut(admin, id, body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	send := func(server *Server, target string) {
		t.Helper()
		if response := markingSend(server, http.MethodPost, target, ""); !markingDone(response) {
			t.Fatalf("%s: %d %s", target, response.Code, response.Body.String())
		}
	}

	stage(`{"rows":[2],"stage":"received"}`)
	codes := rowCodes(t, admin, id, 2)
	send(admin, path+"/return")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageReceived || repo.files[id].ReceivedCount != 1 {
		t.Errorf("возврат стёр статус: %+v", row)
	}
	send(client, path+"/submit")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageReceived || !slices.Equal(rowCodes(t, admin, id, 2), codes) || repo.files[id].ReceivedCount != 1 {
		t.Errorf("отправка сняла полученные коды: %+v", row)
	}

	stage(`{"rows":[2],"stage":"rejected","note":"брак"}`)
	send(admin, path+"/return")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageRejected || repo.files[id].RejectedCount != 1 {
		t.Errorf("возврат снял отклонение: %+v", row)
	}
	send(client, path+"/submit")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageRejected || row.StageNote != "брак" || repo.files[id].RejectedCount != 1 || repo.files[id].SentCount != 1 {
		t.Errorf("повторная отправка сняла отклонение нетронутой строки: %+v, rejected %d", row, repo.files[id].RejectedCount)
	}

	stage(`{"rows":[2],"stage":"processing"}`)
	send(client, path+"/withdraw")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageProcessing || repo.files[id].ProcessingCount != 1 || repo.files[id].SentCount != 0 {
		t.Errorf("отзыв стёр статус: %+v", row)
	}
	send(client, path+"/submit")
	if row := storedRows(t, repo, id)[2]; row.Stage != marking.StageProcessing || repo.files[id].ProcessingCount != 1 {
		t.Errorf("отправка сняла «на обработке»: %+v", row)
	}
}

// Смена листа заказа с кодами — 409, лист и коды прежние (строки с кодами закрыты), в том числе если коды выдали, пока
// лист разбирался; сняли «Получена» со всех строк — лист меняется, счётчики этапов — 0.
func TestMarkingStagesSheetChange(t *testing.T) {
	noTempLeft(t)
	server, repo := markingServer(repository.RoleAdmin)
	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated)
	readyForCodes(t, repo, created.ID)
	if response := stagesPut(server, created.ID, `{"all":true,"stage":"received"}`); response.Code != http.StatusOK || len(repo.codes) != 8 {
		t.Fatalf("выдача: %d %s, кодов %d", response.Code, response.Body.String(), len(repo.codes))
	}
	before := *repo.files[created.ID]
	if response := markingSend(server, http.MethodPost, markingPath(created.ID)+"/sheet", `{"sheet":"Второй"}`); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Коды уже выданы: лист не сменить") || !reflectEqualFile(before, *repo.files[created.ID]) || len(repo.codes) != 8 {
		t.Fatalf("смена листа с кодами: %d %s, кодов %d", response.Code, response.Body.String(), len(repo.codes))
	}
	rows, _ := json.Marshal(slices.Collect(maps.Keys(storedRows(t, repo, created.ID))))
	clear := func() {
		if response := stagesPut(server, created.ID, `{"rows":`+string(rows)+`,"stage":""}`); response.Code != http.StatusOK {
			t.Fatalf("снятие статусов: %d %s", response.Code, response.Body.String())
		}
	}
	clear()
	// Коды выдали, пока лист разбирался: запись листа их не стирает — тот же отказ.
	repo.beforeSheet = func() {
		repo.beforeSheet = nil
		stagesPut(server, created.ID, `{"all":true,"stage":"received"}`)
	}
	if response := markingSend(server, http.MethodPost, markingPath(created.ID)+"/sheet", `{"sheet":"Второй"}`); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Коды уже выданы: лист не сменить") || repo.files[created.ID].Sheet != "Sheet1" || len(repo.codes) != 8 {
		t.Fatalf("коды выданы за время разбора: %d %s, лист %q, кодов %d", response.Code, response.Body.String(), repo.files[created.ID].Sheet, len(repo.codes))
	}
	clear()
	if response := markingSend(server, http.MethodPost, markingPath(created.ID)+"/sheet", `{"sheet":"Второй"}`); response.Code != http.StatusOK {
		t.Fatalf("смена листа: %d %s", response.Code, response.Body.String())
	}
	if repo.files[created.ID].Sheet != "Второй" || len(repo.codes) != 0 || len(rowCodes(t, server, created.ID, 2)) != 0 {
		t.Errorf("после смены листа: лист %q, кодов %d", repo.files[created.ID].Sheet, len(repo.codes))
	}
	if counts := stageCounts(t, server, created.ID); counts != [3]int{0, 0, 0} {
		t.Errorf("счётчики после смены листа: %v", counts)
	}
}

// Коды строки: клиент-владелец читает (и заказ на модерации), но только открытые ему (до открытия — пустой массив), посторонний — 404, строка без кодов — пустой массив, номер
// не число — 400.
func TestMarkingRowCodes(t *testing.T) {
	repo, id := pendingOrder(t)
	client := as(repo, 1, repository.RoleClient)
	if codes := rowCodes(t, client, id, 5); len(codes) != 0 {
		t.Errorf("клиент до открытия: %v", codes)
	}
	decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id))
	if codes := rowCodes(t, client, id, 5); len(codes) != 6 || len(codes[0]) != 31 {
		t.Errorf("клиент: %v", codes)
	}
	if response := markingGet(client, markingPath(id)+"/marks/3"); response.Code != http.StatusOK || response.Body.String() != `{"codes":[]}` {
		t.Errorf("без кодов: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(client, markingPath(id)+"/marks/x"); response.Code != http.StatusBadRequest {
		t.Errorf("не число: %d %s", response.Code, response.Body.String())
	}
	for _, server := range []*Server{as(repo, 9, repository.RoleClient), as(repo, 4, repository.RoleModerator)} {
		if response := markingGet(server, markingPath(id)+"/marks/5"); response.Code != http.StatusNotFound {
			t.Errorf("посторонний: %d %s", response.Code, response.Body.String())
		}
	}
}

// Таблицу изменили между чтением и записью статусов — 409, ничего не записано; повторный запрос проходит.
func TestMarkingStagesRace(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(time.Microsecond) }
	response := stagesPut(server, id, `{"rows":[5],"stage":"received"}`)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Таблица изменилась, повторите") || len(repo.codes) != 0 ||
		storedRows(t, repo, id)[5].Stage != "" {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	repo.beforeStages = nil
	if response := stagesPut(server, id, `{"rows":[5],"stage":"received"}`); response.Code != http.StatusOK || len(repo.codes) != 6 {
		t.Errorf("ещё раз: %d %s", response.Code, response.Body.String())
	}
}

// «Итого пар» читается как проверкой программой: «1 200» — 1200 кодов, «12,00» — 12.
func TestMarkingStagesPairsLikeCheck(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", stagesPairs(t, map[int]string{5: "1 200", 6: "12,00"}), "")
	readyForCodes(t, repo, id)
	if response := stagesPut(server, id, `{"rows":[5,6],"stage":"received"}`); response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	stored := storedRows(t, repo, id)
	if len(rowCodes(t, server, id, 5)) != 1200 || len(rowCodes(t, server, id, 6)) != 12 || stored[5].Marks != 1200 || stored[6].Marks != 12 {
		t.Errorf("кодов: %d и %d", stored[5].Marks, stored[6].Marks)
	}
}

// Всем, а выдать некому — 400, ничего не записано (updated_at тот же): у оставшейся строки «Итого пар» не читается
// («12 пар»), или все строки уже получили коды или отклонены.
func TestMarkingStagesAllNothing(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", stagesPairs(t, map[int]string{7: "12 пар"}), "")
	readyForCodes(t, repo, id)
	for _, body := range []string{`{"rows":[5],"stage":"received"}`, `{"rows":[6],"stage":"rejected","note":"брак"}`} {
		if response := stagesPut(server, id, body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	check := func(name string) {
		t.Helper()
		before, codes := *repo.files[id], len(repo.codes)
		response := stagesPut(server, id, `{"all":true,"stage":"received"}`)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Нет строк для выдачи кодов: проверьте вопросы, обязательные поля и замечания в строках") {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) || !repo.files[id].UpdatedAt.Equal(before.UpdatedAt) || len(repo.codes) != codes {
			t.Errorf("%s: записано", name)
		}
	}
	check("«12 пар»")
	if response := stagesPut(server, id, `{"rows":[7],"stage":"rejected","note":"нет пар"}`); response.Code != http.StatusOK {
		t.Fatalf("отклонение 7: %d %s", response.Code, response.Body.String())
	}
	check("все получены или отклонены")
}

// Клиент до отправки добавил новую строку с подделанными stage, stageNote и marks — у сохранённой строки они пустые,
// счётчики 0.
func TestMarkingStagesClientNewRow(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	repo.users[1] = repository.User{ID: 1, Name: "Клиент", Role: repository.RoleClient}
	table := stagesRowsJSON(t)
	id := addFile(t, repo, "заказ.xlsx", table, "")
	readyForCodes(t, repo, id)
	var rows []marking.Row
	if err := json.Unmarshal([]byte(table), &rows); err != nil {
		t.Fatal(err)
	}
	added := marking.Row{SourceRow: 8, Cells: rows[0].Cells, Stage: marking.StageReceived, StageNote: "сам", Marks: 6}
	encoded, _ := json.Marshal(append(rows, added))
	response := markingSend(as(repo, 1, repository.RoleClient), http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":`+string(encoded)+`}`)
	if response.Code != http.StatusOK || strings.Contains(response.Body.String(), `"stage"`) || strings.Contains(response.Body.String(), `"marks"`) {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if row, ok := storedRows(t, repo, id)[8]; !ok || row.Stage != "" || row.StageNote != "" || row.Marks != 0 {
		t.Errorf("новая строка: %v %+v", ok, row)
	}
	if counts := stageCounts(t, server, id); counts != [3]int{0, 0, 0} || len(repo.codes) != 0 {
		t.Errorf("счётчики %v, кодов %d", counts, len(repo.codes))
	}
}

// resolveLast — отказ последней строке без решения, 7 (pendingOrder, staffOrder): после него маркировки открываются сами.
func resolveLast(server *Server, id int64) *httptest.ResponseRecorder {
	return stagesPut(server, id, `{"rows":[7],"stage":"rejected","note":"нет пар"}`)
}

// marksResponse — часть ответа «файл» о маркировках.
type marksResponse struct {
	ClientOrder   bool          `json:"clientOrder"`
	MarksOpenedAt *time.Time    `json:"marksOpenedAt"`
	Rows          []marking.Row `json:"rows"`
}

// row — строка ответа с номером n; нет — пустая.
func (r marksResponse) row(n int) marking.Row {
	for _, row := range r.Rows {
		if row.SourceRow == n {
			return row
		}
	}
	return marking.Row{}
}

func decodeMarks(t *testing.T, response *httptest.ResponseRecorder) marksResponse {
	t.Helper()
	decodeFile(t, response, http.StatusOK)
	var out marksResponse
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// markedOrder — pendingOrder, где строка 7 отклонена («нет пар»): решение есть у каждой строки, клиенту открыт.
func markedOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, id := pendingOrder(t)
	if view := decodeMarks(t, resolveLast(as(repo, 2, repository.RoleImporter), id)); view.MarksOpenedAt == nil {
		t.Fatal("маркировки не открылись")
	}
	return repo, id
}

// pendingOrder — отправленный заказ клиента 1, который ведёт импортер 2 (сотрудники — assigneeSetup, администратор — 5):
// строка 5 получила 6 кодов, строка 6 — 4, строка 7 без решения; клиенту не открыт.
func pendingOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	repo, _ := assigneeSetup(t)
	id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	repo.files[id].SentCount, repo.files[id].AssigneeID = 3, new(int64(2))
	decodeFile(t, stagesPut(as(repo, 2, repository.RoleImporter), id, `{"rows":[5,6],"stage":"received"}`), http.StatusOK)
	if len(repo.codes) != 10 {
		t.Fatalf("кодов %d", len(repo.codes))
	}
	return repo, id
}

// noMarks — клиент 1 маркировок заказа не видит: ни в одном его ответе нет ни кода, ни числа, ни статуса «получено», и
// marksOpenedAt — null.
func noMarks(t *testing.T, name string, repo *markingRepository, id int64) {
	t.Helper()
	client := as(repo, 1, repository.RoleClient)
	if opened := decodeMarks(t, markingGet(client, markingPath(id))); opened.MarksOpenedAt != nil {
		t.Errorf("%s: marksOpenedAt %v", name, opened.MarksOpenedAt)
	}
	if counts := stageCounts(t, client, id); counts[1] != 0 {
		t.Errorf("%s: в списке получено %d", name, counts[1])
	}
	targets := []string{markingPath(id), "/api/marking/files"}
	for row := range storedRows(t, repo, id) {
		if codes := rowCodes(t, client, id, row); len(codes) != 0 {
			t.Errorf("%s: коды строки %d: %v", name, row, codes)
		}
		targets = append(targets, markingPath(id)+"/marks/"+strconv.Itoa(row))
	}
	for _, target := range targets {
		body := markingGet(client, target).Body.String()
		for _, part := range []string{`"marks":`, `"boxNo":`, `"stage":"received"`} {
			if strings.Contains(body, part) {
				t.Errorf("%s: GET %s: есть %s", name, target, part)
			}
		}
		for _, code := range repo.codes {
			// «01» + GTIN + «21» — цифры: серийный номер в JSON экранируется.
			if code.FileID == id && strings.Contains(body, code.Code[:18]) {
				t.Errorf("%s: GET %s: есть код строки %d", name, target, code.SourceRow)
			}
		}
	}
}

// Маркировки открываются клиенту сами, той же записью, что и последнее решение: до него клиент видит полученные строки
// «на обработке», без числа и кодов, а импортер заказа и администратор — всё; после — клиент видит то же, что они.
func TestMarkingMarksOpen(t *testing.T) {
	repo, id := pendingOrder(t)
	client := as(repo, 1, repository.RoleClient)
	staff := map[string]*Server{"импортер": as(repo, 2, repository.RoleImporter), "администратор": as(repo, 5, repository.RoleAdmin)}
	sees := func(name string, server *Server, seventh string, counts [3]int) {
		t.Helper()
		view := decodeMarks(t, markingGet(server, markingPath(id)))
		five, six := view.row(5), view.row(6)
		if !view.ClientOrder || five.Stage != marking.StageReceived || five.Marks != 6 || six.Stage != marking.StageReceived || six.Marks != 4 ||
			view.row(7).Stage != seventh {
			t.Errorf("%s: %+v", name, view)
		}
		if got := stageCounts(t, server, id); got != counts {
			t.Errorf("%s: счётчики %v", name, got)
		}
		if a, b := len(rowCodes(t, server, id, 5)), len(rowCodes(t, server, id, 6)); a != 6 || b != 4 {
			t.Errorf("%s: кодов %d и %d", name, a, b)
		}
	}

	noMarks(t, "до последнего решения", repo, id)
	view := decodeMarks(t, markingGet(client, markingPath(id)))
	if !view.ClientOrder || view.row(5).Stage != marking.StageProcessing || view.row(6).Stage != marking.StageProcessing || view.row(7).Stage != "" {
		t.Errorf("клиент до открытия: %+v", view)
	}
	if counts := stageCounts(t, client, id); counts != [3]int{2, 0, 0} {
		t.Errorf("клиент до открытия: счётчики %v", counts)
	}
	for name, server := range staff {
		sees(name+" до открытия", server, "", [3]int{0, 2, 0})
	}
	decodeMarks(t, stagesPut(staff["импортер"], id, `{"rows":[7],"stage":"processing"}`))
	noMarks(t, "последняя строка на обработке", repo, id)

	opened := decodeMarks(t, resolveLast(staff["импортер"], id))
	if opened.MarksOpenedAt == nil || opened.row(5).Marks != 6 {
		t.Fatalf("последнее решение: %+v", opened)
	}
	sees("клиент после открытия", client, marking.StageRejected, [3]int{0, 2, 1})
	if view := decodeMarks(t, markingGet(client, markingPath(id))); view.MarksOpenedAt == nil || !view.MarksOpenedAt.Equal(*opened.MarksOpenedAt) || view.row(7).StageNote != "нет пар" {
		t.Errorf("клиент после открытия: %+v", view)
	}
}

// Не открываются: все строки отклонены; заказ сотрудника без клиента. Ручного открытия нет: open-marks — 404 всем.
func TestMarkingMarksNotOpen(t *testing.T) {
	repo, id := pendingOrder(t)
	admin := as(repo, 5, repository.RoleAdmin)
	if view := decodeMarks(t, stagesPut(admin, id, `{"rows":[5,6,7],"stage":"rejected","note":"брак"}`)); view.MarksOpenedAt != nil {
		t.Error("все отклонены: открыт")
	}
	repo, id = pendingOrder(t)
	repo.files[id].CreatedBy = new(int64(4))
	if view := decodeMarks(t, resolveLast(as(repo, 5, repository.RoleAdmin), id)); view.MarksOpenedAt != nil {
		t.Error("заказ сотрудника без клиента: открыт")
	}
	repo, id = pendingOrder(t)
	before := *repo.files[id]
	for user, role := range map[int64]string{1: repository.RoleClient, 2: repository.RoleImporter, 4: repository.RoleModerator, 5: repository.RoleAdmin} {
		if response := markingSend(as(repo, user, role), http.MethodPost, markingPath(id)+"/open-marks", ""); response.Code != http.StatusNotFound {
			t.Errorf("open-marks, %s: %d %s", role, response.Code, response.Body.String())
		}
	}
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Error("open-marks изменил заказ")
	}
}

// Возврат и снятие последней маркировки закрывают клиенту весь заказ; строка без решения (новая или со снятым статусом),
// отклонение полученной, холостая повторная выдача уже получившим строкам и сохранение той же таблицы сотрудником — нет:
// коды остальных строк остаются у клиента. Удалили последнюю строку без решения — открывается.
func TestMarkingMarksClosed(t *testing.T) {
	for _, tc := range []struct {
		name, method, path, body string
		open                     bool
	}{
		{"снятие статуса", http.MethodPut, "/stages", `{"rows":[6],"stage":""}`, true},
		{"на обработке", http.MethodPut, "/stages", `{"rows":[6],"stage":"processing"}`, true},
		{"отклонение", http.MethodPut, "/stages", `{"rows":[6],"stage":"rejected","note":"брак"}`, true},
		{"снятие отклонения", http.MethodPut, "/stages", `{"rows":[7],"stage":""}`, true},
		{"возврат клиенту", http.MethodPost, "/return", "", false},
		{"повторная выдача", http.MethodPut, "/stages", `{"rows":[5,6],"stage":"received"}`, true},
		{"сохранение таблицы", http.MethodPut, "", `{"sheet":"Sheet1","rows":` + stagesRowsJSON(t) + `}`, true},
		{"новая строка", http.MethodPut, "", `{"sheet":"Sheet1","rows":` + fullRows(t, strings.TrimSuffix(stagesRowsJSON(t), "]")+`,{"sourceRow":99,"cells":{"brand":{"value":"BONAVI","status":"ok"}}}]`) + `}`, true},
	} {
		repo, id := markedOrder(t)
		admin := as(repo, 5, repository.RoleAdmin)
		if response := markingSend(admin, tc.method, markingPath(id)+tc.path, tc.body); response.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if len(rowCodes(t, admin, id, 5)) != 6 {
			t.Errorf("%s: коды строки 5 пропали", tc.name)
		}
		if !tc.open {
			noMarks(t, tc.name, repo, id)
			continue
		}
		view := decodeMarks(t, markingGet(as(repo, 1, repository.RoleClient), markingPath(id)))
		if view.MarksOpenedAt == nil || view.row(5).Marks != 6 || len(rowCodes(t, as(repo, 1, repository.RoleClient), id, 5)) != 6 {
			t.Errorf("%s: доступ закрыт: %+v", tc.name, view)
		}
	}
	// Маркировок не осталось: снимаются по одной — закрывает последняя.
	for _, body := range []string{`{"rows":[%d],"stage":""}`, `{"rows":[%d],"stage":"processing"}`, `{"rows":[%d],"stage":"rejected","note":"брак"}`} {
		repo, id := markedOrder(t)
		admin := as(repo, 5, repository.RoleAdmin)
		if view := decodeMarks(t, stagesPut(admin, id, fmt.Sprintf(body, 6))); view.MarksOpenedAt == nil {
			t.Errorf("%s: закрыт, хотя у строки 5 маркировки есть", body)
		}
		if view := decodeMarks(t, stagesPut(admin, id, fmt.Sprintf(body, 5))); view.MarksOpenedAt != nil {
			t.Errorf("%s: маркировок нет, а доступ открыт", body)
		}
		noMarks(t, body, repo, id)
	}
	repo, id := pendingOrder(t)
	admin := as(repo, 5, repository.RoleAdmin)
	body := tableBody(t, admin, id, nil)
	var table map[string]any
	if err := json.Unmarshal([]byte(body), &table); err != nil {
		t.Fatal(err)
	}
	table["rows"] = slices.DeleteFunc(table["rows"].([]any), func(row any) bool { return row.(map[string]any)["sourceRow"] == float64(7) })
	encoded, _ := json.Marshal(table)
	if response := markingSend(admin, http.MethodPut, markingPath(id), string(encoded)); response.Code != http.StatusOK {
		t.Fatalf("удаление строки: %d %s", response.Code, response.Body.String())
	}
	if repo.files[id].MarksOpenedAt == nil || len(rowCodes(t, as(repo, 1, repository.RoleClient), id, 5)) != 6 {
		t.Error("удалили последнюю строку без решения: закрыт")
	}
}

// Возврат скрывает коды от клиента, повторная отправка (коды есть у всех строк) сразу открывает их снова — те же. Отзыв
// владельцем заказа с кодами — 409, заказ остаётся на модерации и открытым.
func TestMarkingMarksResubmit(t *testing.T) {
	for _, action := range []string{"return", "withdraw"} {
		repo, id := sentOrder(t)
		readyForCodes(t, repo, id)
		admin := as(repo, 5, repository.RoleAdmin)
		client := withChecker(as(repo, 1, repository.RoleClient), repo)
		decodeFile(t, stagesPut(admin, id, `{"rows":[2],"stage":"received"}`), http.StatusOK)
		codes := rowCodes(t, client, id, 2)
		if len(codes) != 1 {
			t.Fatalf("%s: коды после открытия: %v", action, codes)
		}
		if action == "withdraw" { // отзывает владелец
			if response := markingSend(client, http.MethodPost, markingPath(id)+"/withdraw", ""); response.Code != http.StatusConflict ||
				!strings.Contains(response.Body.String(), "У заказа уже есть маркировки: вернуть на правку нельзя") ||
				repo.files[id].SentCount != 1 || repo.files[id].MarksOpenedAt == nil {
				t.Errorf("withdraw с кодами: %d %s", response.Code, response.Body.String())
			}
			continue
		}
		if response := markingSend(admin, http.MethodPost, markingPath(id)+"/"+action, ""); !markingDone(response) || repo.files[id].SentCount != 0 {
			t.Fatalf("%s: %d %s", action, response.Code, response.Body.String())
		}
		noMarks(t, action, repo, id)
		if response := markingSend(client, http.MethodPost, markingPath(id)+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
			t.Fatalf("%s, отправка: %d %s", action, response.Code, response.Body.String())
		}
		if repo.files[id].MarksOpenedAt == nil || !slices.Equal(rowCodes(t, client, id, 2), codes) || !slices.Equal(rowCodes(t, admin, id, 2), codes) {
			t.Errorf("%s: после повторной отправки клиент кодов не видит или они другие", action)
		}
	}
}

// Отправка сама ничего не выдаёт (имитации модерации нет): заказ клиента, поставщика и импортера остаётся на модерации без
// кодов, наименований и столбцов правила, маркировки закрыты. Коды выдал сотрудник — клиент и поставщик их видят, такой
// заказ на правку не возвращается. Повторная отправка после возврата: коды те же, маркировки снова открыты.
func TestMarkingSubmitIssuesNothing(t *testing.T) {
	for _, tc := range []struct{ name, role string }{
		{"клиент", repository.RoleClient},
		{"импортер", repository.RoleImporter},
		{"поставщик", repository.RoleSupplier},
	} {
		_, repo := markingServer(tc.role)
		repo.users[1] = repository.User{ID: 1, Name: "Владелец", Role: tc.role}
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		owner := withChecker(as(repo, 1, tc.role), repo)
		if response := markingSend(owner, http.MethodPost, markingPath(id)+"/check", ""); response.Code != http.StatusOK {
			t.Fatalf("%s, проверка: %d %s", tc.name, response.Code, response.Body.String())
		}
		if response := markingSend(owner, http.MethodPost, markingPath(id)+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
			t.Fatalf("%s, отправка: %d %s", tc.name, response.Code, response.Body.String())
		}
		if row := storedRows(t, repo, id)[2]; row.Stage != "" || row.Cells["name"].Value != "" || len(repo.codes) != 0 ||
			repo.files[id].MarksOpenedAt != nil || repo.files[id].RulesAppliedAt != nil {
			t.Errorf("%s: выдано без модерации: %+v, кодов %d, правило %v", tc.name, row, len(repo.codes), repo.files[id].RulesAppliedAt)
		}
		if tc.role == repository.RoleImporter {
			continue
		}
		readyForCodes(t, repo, id)
		decodeFile(t, stagesPut(as(repo, 5, repository.RoleAdmin), id, `{"all":true,"stage":"received"}`), http.StatusOK)
		view := decodeMarks(t, markingGet(owner, markingPath(id)))
		if view.MarksOpenedAt == nil || view.row(2).Stage != marking.StageReceived || view.row(2).Marks != 1 || view.row(2).BoxNo != 15271 {
			t.Errorf("%s: клиент видит %+v", tc.name, view)
		}
		codes := rowCodes(t, owner, id, 2)
		if len(codes) != 1 || len(codes[0]) != 31 {
			t.Errorf("%s: коды клиента %v", tc.name, codes)
		}
		if decodeFile(t, markingGet(owner, markingPath(id)), http.StatusOK).Free {
			t.Errorf("%s: заказ с кодами — free (можно вернуть на правку)", tc.name)
		}
		if response := markingSend(owner, http.MethodPost, markingPath(id)+"/withdraw", ""); response.Code != http.StatusConflict ||
			!strings.Contains(response.Body.String(), "У заказа уже есть маркировки: вернуть на правку нельзя") || repo.files[id].SentCount != 1 {
			t.Errorf("%s, вернуть на правку с кодами: %d %s", tc.name, response.Code, response.Body.String())
		}
		if response := markingSend(as(repo, 5, repository.RoleAdmin), http.MethodPost, markingPath(id)+"/return", ""); !markingDone(response) {
			t.Fatalf("%s, возврат: %d %s", tc.name, response.Code, response.Body.String())
		}
		if response := markingSend(owner, http.MethodPost, markingPath(id)+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
			t.Fatalf("%s, повторная отправка: %d %s", tc.name, response.Code, response.Body.String())
		}
		if view := decodeMarks(t, markingGet(owner, markingPath(id))); view.MarksOpenedAt == nil || !slices.Equal(rowCodes(t, owner, id, 2), codes) || len(repo.codes) != 1 {
			t.Errorf("%s, после повторной отправки: %+v, кодов %d", tc.name, view, len(repo.codes))
		}
	}
}

// Клиент сохраняет возвращённый заказ таблицей, как он её видит (полученные — «на обработке», без числа): в ответе
// маркировки скрыты, а в БД строки остаются полученными, с прежним числом и кодами.
func TestMarkingHiddenMarksNotSaved(t *testing.T) {
	repo, id := markedOrder(t)
	admin, client := as(repo, 5, repository.RoleAdmin), as(repo, 1, repository.RoleClient)
	if response := markingSend(admin, http.MethodPost, markingPath(id)+"/return", ""); !markingDone(response) {
		t.Fatalf("возврат: %d %s", response.Code, response.Body.String())
	}
	seen, err := json.Marshal(decodeMarks(t, markingGet(client, markingPath(id))).Rows)
	if err != nil {
		t.Fatal(err)
	}
	response := markingSend(client, http.MethodPut, markingPath(id), `{"sheet":"Sheet1","rows":`+string(seen)+`}`)
	var saved marksResponse
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil {
		t.Fatalf("сохранение: %d %s", response.Code, response.Body.String())
	}
	if strings.Contains(response.Body.String(), `"marks"`) || saved.row(5).Stage != marking.StageProcessing || saved.row(6).Stage != marking.StageProcessing ||
		saved.row(7).Stage != marking.StageRejected || saved.row(7).StageNote != "нет пар" {
		t.Errorf("ответ клиенту: %+v", saved.Rows)
	}
	rows := storedRows(t, repo, id)
	if rows[5].Stage != marking.StageReceived || rows[5].Marks != 6 || rows[6].Stage != marking.StageReceived || rows[6].Marks != 4 ||
		rows[7].Stage != marking.StageRejected || rows[7].StageNote != "нет пар" {
		t.Errorf("в БД: %+v %+v %+v", rows[5], rows[6], rows[7])
	}
	if counts := stageCounts(t, admin, id); counts != [3]int{0, 2, 1} || len(repo.codes) != 10 {
		t.Errorf("счётчики %v, кодов %d", counts, len(repo.codes))
	}
	noMarks(t, "после сохранения", repo, id)
}

// Свой заказ импортера и модератора (без клиента): маркировки видны владельцу сразу, хотя открывать их некому.
func TestMarkingStaffOwnMarks(t *testing.T) {
	repo, o := assigneeSetup(t)
	for _, tc := range []struct {
		name string
		user int64
		role string
		id   int64
	}{
		{"импортер", 2, repository.RoleImporter, o.own},
		{"модератор", 4, repository.RoleModerator, o.moder},
	} {
		readyForCodes(t, repo, tc.id)
		decodeFile(t, stagesPut(as(repo, 5, repository.RoleAdmin), tc.id, `{"rows":[2],"stage":"received"}`), http.StatusOK)
		owner := as(repo, tc.user, tc.role)
		view := decodeMarks(t, markingGet(owner, markingPath(tc.id)))
		if view.ClientOrder || view.MarksOpenedAt != nil || view.row(2).Stage != marking.StageReceived || view.row(2).Marks != 1 {
			t.Errorf("%s: %+v", tc.name, view)
		}
		if counts := stageCounts(t, owner, tc.id); counts != [3]int{0, 1, 0} || len(rowCodes(t, owner, tc.id, 2)) != 1 {
			t.Errorf("%s: счётчики %v", tc.name, counts)
		}
	}
}

// Заказ поставщика ведётся как заказ клиента до модерации: отправленный — только чтение (409), без полей правила и без
// кодов; импортер его видит, берёт, ставит статусы; пока маркировки закрыты, коды поставщику не отдаются, открыты — видны,
// как клиенту; после возврата поставщик снова правит, а статусы на неотправленном — 409.
func TestMarkingSupplierOrder(t *testing.T) {
	repo, _ := assigneeSetup(t)
	repo.users[1] = repository.User{ID: 1, Name: "Поставщик", Role: repository.RoleSupplier}
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	path := markingPath(id)
	supplier := withChecker(as(repo, 1, repository.RoleSupplier), repo)
	if response := markingSend(supplier, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(supplier, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Fatalf("отправка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(supplier, http.MethodPost, path+"/withdraw", ""); !markingDone(response) || repo.files[id].SentCount != 0 {
		t.Fatalf("отзыв: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(supplier, http.MethodPost, path+"/submit", ""); !markingDone(response) {
		t.Fatalf("повторная отправка: %d %s", response.Code, response.Body.String())
	}
	before := *repo.files[id]
	if response := markingSend(supplier, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ на модерации: изменения недоступны") || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("PUT отправленного: %d %s", response.Code, response.Body.String())
	}

	importer := as(repo, 2, repository.RoleImporter)
	if items := markingList(t, importer); !slices.ContainsFunc(items, func(item repository.MarkingFileSummary) bool { return item.ID == id && item.Free }) {
		t.Errorf("импортер не видит свободный заказ поставщика: %+v", items)
	}
	if response := markingSend(importer, http.MethodPost, path+"/take", ""); !markingDone(response) || !sameID(repo.files[id].AssigneeID, new(int64(2))) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	readyForCodes(t, repo, id)
	decodeFile(t, stagesPut(importer, id, `{"rows":[2],"stage":"received"}`), http.StatusOK)
	opened := repo.files[id].MarksOpenedAt
	if len(repo.codes) == 0 || opened == nil {
		t.Fatalf("кодов %d, открыт %v", len(repo.codes), opened)
	}
	repo.files[id].MarksOpenedAt = nil // закрытый заказ поставщика
	response := markingGet(supplier, path)
	if view := decodeMarks(t, response); ruleKeysIn(response.Body.String()) != nil || !view.ClientOrder || view.row(2).Stage == marking.StageReceived {
		t.Errorf("GET поставщика: %s", response.Body.String())
	}
	// Импортеру заказ поставщика — заказ владельца-клиента: по нему сайт узнаёт заказ клиента или поставщика (clientOrder).
	if view := decodeMarks(t, markingGet(importer, path)); !view.ClientOrder {
		t.Errorf("GET импортера: clientOrder false у заказа поставщика")
	}
	if codes := rowCodes(t, supplier, id, 2); len(codes) != 0 {
		t.Errorf("коды поставщику: %v", codes)
	}
	for _, target := range []string{path, path + "/marks/2", "/api/marking/files"} {
		body := markingGet(supplier, target).Body.String()
		for _, code := range repo.codes {
			if strings.Contains(body, code.Code[:18]) {
				t.Errorf("GET %s: есть код", target)
			}
		}
	}

	repo.files[id].MarksOpenedAt = opened
	if view := decodeMarks(t, markingGet(supplier, path)); view.row(2).Stage != marking.StageReceived || view.row(2).Marks != 1 || view.row(2).BoxNo == 0 {
		t.Errorf("поставщик после открытия: %+v", view.row(2))
	}
	if codes := rowCodes(t, supplier, id, 2); len(codes) != 1 {
		t.Errorf("коды поставщику после открытия: %v", codes)
	}

	if response := markingSend(importer, http.MethodPost, path+"/return", ""); !markingDone(response) || repo.files[id].SentCount != 0 {
		t.Fatalf("вернуть: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(supplier, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT после возврата: %d %s", response.Code, response.Body.String())
	}
	if response := stagesPut(as(repo, 5, repository.RoleAdmin), id, `{"rows":[2],"stage":"processing"}`); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ не отправлен на модерацию") {
		t.Errorf("статусы на возвращённом заказе поставщика: %d %s", response.Code, response.Body.String())
	}
}
