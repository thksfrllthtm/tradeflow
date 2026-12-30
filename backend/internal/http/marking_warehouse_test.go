package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
)

// writtenOff — единственное списание repo: строка row (порядковый number) до списания — «Получена» с marks кодами, причина,
// кто и за чей счёт.
func writtenOff(t *testing.T, name string, repo *markingRepository, id int64, row, number, marks int, reason string, by int64, ours bool) {
	t.Helper()
	if len(repo.writeoffs) != 1 {
		t.Fatalf("%s: списаний %d", name, len(repo.writeoffs))
	}
	e := repo.writeoffs[0]
	var before marking.Row
	if err := json.Unmarshal(e.RowBefore, &before); err != nil {
		t.Fatal(err)
	}
	if e.FileID != id || e.SourceRow == nil || *e.SourceRow != row || e.RowNo == nil || *e.RowNo != number || e.Reason != reason || e.ByID != by || e.Ours != ours ||
		before.SourceRow != row || before.Marks != marks || before.Stage != marking.StageReceived || len(before.Cells) == 0 {
		t.Errorf("%s: %+v, строка %+v", name, e, before)
	}
}

// Сотрудник снял «Получена» — списание за счёт компании с его id; у строк без кодов (отклонённой, без решения) списания нет, а
// незаписанное (таблица изменилась) ничего не списывает.
func TestMarkingStagesWriteoff(t *testing.T) {
	repo, id := markedOrder(t)
	importer := as(repo, 2, repository.RoleImporter)
	repo.beforeStages = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(1) }
	if response := stagesPut(importer, id, `{"rows":[6],"stage":""}`); response.Code != http.StatusConflict || len(repo.writeoffs) != 0 {
		t.Errorf("гонка: %d, списания %+v", response.Code, repo.writeoffs)
	}
	repo.beforeStages = nil
	decodeFile(t, stagesPut(importer, id, `{"rows":[6,7],"stage":"processing"}`), http.StatusOK)
	writtenOff(t, "снятие", repo, id, 6, 2, 4, repository.MarkingWriteoffStage, 2, true)
	decodeFile(t, stagesPut(importer, id, `{"rows":[6],"stage":""}`), http.StatusOK)
	if len(repo.writeoffs) != 1 {
		t.Errorf("строка без кодов: %+v", repo.writeoffs)
	}
}

// Сотрудник не ответил на просьбу о правке, а сам сменил статус строки: причина — статус, но платит клиент — правку просил он.
func TestMarkingAskedStageWriteoff(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.send("просьба", o.client, http.MethodPost, "/rows/5/edit-request", "", http.StatusOK, "")
	decodeFile(t, stagesPut(o.importer, id, `{"rows":[5],"stage":"processing"}`), http.StatusOK)
	writtenOff(t, "статус при просьбе", repo, id, 5, 1, 6, repository.MarkingWriteoffStage, 2, false)
}

// Владелец просил правку, сотрудник разрешил — списание платит клиент; отказ и отклонённая строка (кодов нет) не списывают.
// Время просьбы стоит, пока на неё не ответили, и таблицу переживает.
func TestMarkingRowEditWriteoff(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	ask := func(row string) {
		t.Helper()
		o.send("просьба", o.client, http.MethodPost, "/rows/"+row+"/edit-request", "", http.StatusOK, `"editAt":"`)
	}
	asked := func(row int) bool { return storedRows(t, repo, id)[row].EditAt != nil }
	ask("5")
	at := storedRows(t, repo, id)[5].EditAt
	// Присланное время не принимается, сохранённое остаётся.
	o.send("таблица", o.importer, http.MethodPut, "", tableBody(t, o.importer, id, func(rows map[int]*marking.Row) { rows[5].EditAt = nil }), http.StatusOK, "")
	if kept := storedRows(t, repo, id)[5].EditAt; at == nil || kept == nil || !kept.Equal(*at) {
		t.Errorf("после сохранения таблицы: %v, было %v", kept, at)
	}
	o.send("отзыв", o.client, http.MethodDelete, "/rows/5/edit-request", "", http.StatusOK, "")
	if asked(5) {
		t.Error("отзыв не снял время просьбы")
	}
	ask("5")
	o.send("отказ", o.importer, http.MethodPost, "/rows/5/edit-decision", `{"allow":false,"note":"нет"}`, http.StatusOK, "")
	if asked(5) || len(repo.writeoffs) != 0 {
		t.Errorf("отказ: %+v", repo.writeoffs)
	}
	ask("7")
	o.send("отклонённая", o.importer, http.MethodPost, "/rows/7/edit-decision", `{"allow":true}`, http.StatusOK, "")
	if len(repo.writeoffs) != 0 {
		t.Errorf("строка без кодов: %+v", repo.writeoffs)
	}
	ask("5")
	o.send("разрешение", o.importer, http.MethodPost, "/rows/5/edit-decision", `{"allow":true}`, http.StatusOK, "")
	writtenOff(t, "разрешение", repo, id, 5, 1, 6, repository.MarkingWriteoffEdit, 2, false)
	if asked(5) {
		t.Error("ответ не снял время просьбы")
	}
}

// Повторная отправка исправленной строки обновляет sent_at заказа.
func TestMarkingSubmitOpenSentAt(t *testing.T) {
	repo, id := markedOrder(t)
	o := newEditOrder(t, repo, id)
	o.openRow(5)
	before := time.Now().Add(-time.Hour)
	repo.files[id].SentAt = &before
	o.send("проверка", o.client, http.MethodPost, "/check", "", http.StatusOK, "")
	o.send("отправка", o.client, http.MethodPost, "/submit", "", http.StatusOK, "")
	if at := repo.files[id].SentAt; at == nil || !at.After(before) {
		t.Errorf("повторная отправка строк: sent_at %v, было %v", at, before)
	}
}

// Время отметки «Коды нанесены»: ставится с ней, переживает сохранение таблицы, снимается с ней.
func TestMarkingAppliedAt(t *testing.T) {
	repo, id := markedOrder(t)
	client := as(repo, 1, repository.RoleClient)
	applyRows(t, repo, id, 5)
	at := storedRows(t, repo, id)[5].AppliedAt
	if at == nil || storedRows(t, repo, id)[6].AppliedAt != nil {
		t.Fatalf("после отметки: %v", at)
	}
	importer := as(repo, 2, repository.RoleImporter)
	body := tableBody(t, importer, id, func(rows map[int]*marking.Row) { rows[5].AppliedAt = nil })
	if response := markingSend(importer, http.MethodPut, markingPath(id), body); response.Code != http.StatusOK {
		t.Fatalf("таблица: %d %s", response.Code, response.Body.String())
	}
	if kept := storedRows(t, repo, id)[5].AppliedAt; kept == nil || !kept.Equal(*at) {
		t.Errorf("после сохранения таблицы: %v, было %v", kept, at)
	}
	decodeMarks(t, setApplied(client, id, 5, false))
	if row := storedRows(t, repo, id)[5]; row.Applied || row.AppliedAt != nil {
		t.Errorf("после снятия: %+v", row)
	}
}

// Время просьбы о правке не видно логисту, время отметки «Коды нанесены» — клиенту, пока маркировки закрыты; импортеру заказа
// видны оба.
func TestMarkingTimesHidden(t *testing.T) {
	repo, id := cargoRowsOrder(t)
	var rows []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil {
		t.Fatal(err)
	}
	rows[0].Edit, rows[0].EditAt = marking.EditAsked, new(time.Now())
	repo.files[id].TableRows, _ = json.Marshal(rows)
	repo.files[id].MarksOpenedAt = nil
	for _, tc := range []struct {
		name          string
		server        *Server
		edit, applied bool
	}{
		{"импортёр", as(repo, 2, repository.RoleImporter), true, true},
		{"логист", as(repo, shipCargo, repository.RoleCargo), false, true},
		{"клиент", as(repo, shipClient, repository.RoleClient), true, false},
	} {
		response := markingGet(tc.server, markingPath(id))
		if view := decodeMarks(t, response); view.row(5).SourceRow != 5 {
			t.Fatalf("%s: строки 5 нет", tc.name)
		}
		body := response.Body.String()
		if strings.Contains(body, `"editAt"`) != tc.edit || strings.Contains(body, `"appliedAt"`) != tc.applied {
			t.Errorf("%s: %s", tc.name, body)
		}
	}
}

// Удаление заказа передаёт в базу, кто удалил, — и администратора, для которого проверки автора нет.
func TestDeleteMarkingFileActor(t *testing.T) {
	for role, user := range map[string]int64{repository.RoleAdmin: 5, repository.RoleClient: 1} {
		repo, _ := assigneeSetup(t)
		id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
		if response := markingSend(as(repo, user, role), http.MethodDelete, markingPath(id), ""); !markingDone(response) {
			t.Fatalf("%s: %d %s", role, response.Code, response.Body.String())
		}
		if repo.deletedBy[id] != user {
			t.Errorf("%s: удалил %d", role, repo.deletedBy[id])
		}
	}
}
