package repository

import (
	"errors"
	"slices"
	"testing"
	"time"
)

// Фоновый разбор ИИ на настоящей базе: итог пишется, только пока стоит parsing, и не трогает импортёра, клиента и ключ
// исходника; снятие флага — одному заказу или всем. Закреплённый заказ импортёр видит после отправки или возврата.
func TestMarkingParsing(t *testing.T) {
	f := newShipmentsFixture(t)
	supplier, client := f.user("supplier", "Поставщик", RoleSupplier), f.user("client", "Клиент", RoleClient)
	importer := f.user("importer", "Импортёр", RoleImporter)
	add := func() MarkingFile {
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(`[]`), Remarks: JSON("[]"), CheckAI: JSON("{}"),
			RowCount: 1, SourceKey: "marking/1", CreatedBy: &supplier.ID, ClientID: &client.ID, AssigneeID: &importer.ID, Parsing: true}
		if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file
	}
	parsing := func(id int64) bool {
		t.Helper()
		on, err := f.repo.MarkingFileParsing(f.ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return on
	}
	a, b := add(), add()
	done := MarkingFile{ID: a.ID, TableRows: JSON(`[{"sourceRow":2}]`), RowCount: 1, ReadyCount: 1, AskCount: 2, CheckAI: JSON(`{"used":["x"],"error":"сбой"}`)}
	if !parsing(a.ID) || parsing(-1) {
		t.Error("parsing до итога")
	}
	if err := f.repo.FinishMarkingParse(f.ctx, &done); err != nil {
		t.Fatal(err)
	}
	got, err := f.repo.MarkingFile(f.ctx, a.ID)
	if err != nil || got.Parsing || got.ReadyCount != 1 || got.AskCount != 2 || got.AssigneeID == nil || *got.AssigneeID != importer.ID ||
		got.ClientID == nil || *got.ClientID != client.ID || got.SourceKey != "marking/1" || !got.UpdatedAt.After(a.UpdatedAt) || !parsing(b.ID) {
		t.Errorf("итог: %+v, %v", got, err)
	}
	// Флаг уже снят или заказа нет — ничего не пишется, не ошибка.
	done.AskCount = 9
	for _, id := range []int64{a.ID, -1} {
		done.ID = id
		if err := f.repo.FinishMarkingParse(f.ctx, &done); err != nil {
			t.Errorf("итог %d: %v", id, err)
		}
	}
	if got, _ = f.repo.MarkingFile(f.ctx, a.ID); got.AskCount != 2 {
		t.Errorf("итог записан без parsing: %+v", got)
	}
	c := add()
	if err := f.repo.StopMarkingParsing(f.ctx, b.ID); err != nil || parsing(b.ID) || !parsing(c.ID) {
		t.Errorf("снять одному: %v", err)
	}
	if err := f.repo.StopMarkingParsing(f.ctx, AllMarkingFiles); err != nil || parsing(c.ID) {
		t.Errorf("снять всем: %v", err)
	}

	for _, tc := range []struct {
		name     string
		values   map[string]any
		visible  bool
		returned bool
	}{
		{"не отправлен", map[string]any{"sent_count": 0, "returned_at": nil}, false, false},
		{"отправлен", map[string]any{"sent_count": 1, "returned_at": nil}, true, false},
		{"возвращён", map[string]any{"sent_count": 0, "returned_at": time.Now()}, true, true},
	} {
		if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", c.ID).Updates(tc.values).Error; err != nil {
			t.Fatal(err)
		}
		items, err := f.repo.MarkingFiles(f.ctx, importer.ID, true)
		if err != nil || slices.ContainsFunc(items, func(item MarkingFileSummary) bool { return item.ID == c.ID }) != tc.visible {
			t.Errorf("%s: видимость не %v, %v", tc.name, tc.visible, err)
		}
		if access, err := f.repo.MarkingFileAccess(f.ctx, c.ID); err != nil || access.Returned != tc.returned {
			t.Errorf("%s: %+v, %v", tc.name, access, err)
		}
	}
}

// Зависший parsing (сервер, который вёл разбор, погашен): снимается только у заказа старше срока, итог после этого не
// пишется. Вызывает раз в минуту marking.Service.StartParsingCleanup.
func TestStopStaleMarkingParsing(t *testing.T) {
	f := newShipmentsFixture(t)
	supplier := f.user("supplier", "Поставщик", RoleSupplier)
	add := func(created time.Time) MarkingFile {
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(`[]`), Remarks: JSON("[]"), CheckAI: JSON("{}"),
			CreatedBy: &supplier.ID, Parsing: true, CreatedAt: created}
		if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
			t.Fatal(err)
		}
		return file
	}
	before := time.Now().Add(-15 * time.Minute)
	stuck, fresh := add(before.Add(-time.Minute)), add(before.Add(time.Minute))
	if err := f.repo.StopStaleMarkingParsing(f.ctx, before); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.FinishMarkingParse(f.ctx, &MarkingFile{ID: stuck.ID, TableRows: JSON(`[{"sourceRow":2}]`), AskCount: 9, CheckAI: JSON("{}")}); err != nil {
		t.Fatal(err)
	}
	if got, err := f.repo.MarkingFile(f.ctx, stuck.ID); err != nil || got.Parsing || got.AskCount != 0 {
		t.Errorf("зависший: %+v, %v", got, err)
	}
	if on, err := f.repo.MarkingFileParsing(f.ctx, fresh.ID); err != nil || !on {
		t.Errorf("свежий: parsing %v, %v", on, err)
	}
}

// Смена листа отправленного закреплённого заказа — как возврат на доработку: импортёр его видит и дальше. Неотправленному
// и незакреплённому returned_at не меняется. Отказаться от заказа импортёр может, только когда его видит.
func TestReplaceMarkingSheetReturned(t *testing.T) {
	f := newShipmentsFixture(t)
	supplier, importer := f.user("supplier", "Поставщик", RoleSupplier), f.user("importer", "Импортёр", RoleImporter)
	for _, tc := range []struct {
		name     string
		sent     int
		assignee *int64
		returned bool
		release  error
	}{
		{"отправлен, закреплён", 1, &importer.ID, true, nil},
		{"не отправлен, закреплён", 0, &importer.ID, false, ErrNotFound},
		{"отправлен, свободен", 1, nil, false, ErrMarkingNotAssignee},
	} {
		file := MarkingFile{Name: "заказ.xlsx", Sheets: JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: JSON(`[]`), Remarks: JSON("[]"), CheckAI: JSON("{}"),
			RowCount: 1, SentCount: tc.sent, CreatedBy: &supplier.ID, AssigneeID: tc.assignee}
		if err := f.repo.CreateMarkingFile(f.ctx, &file); err != nil {
			t.Fatal(err)
		}
		if err := f.repo.ReplaceMarkingSheet(f.ctx, &file); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got, err := f.repo.MarkingFile(f.ctx, file.ID)
		if err != nil || got.SentCount != 0 || (got.ReturnedAt != nil) != tc.returned {
			t.Errorf("%s: sent %d, returned_at %v, %v", tc.name, got.SentCount, got.ReturnedAt, err)
		}
		items, err := f.repo.MarkingFiles(f.ctx, importer.ID, true)
		if err != nil || slices.ContainsFunc(items, func(item MarkingFileSummary) bool { return item.ID == file.ID }) != tc.returned {
			t.Errorf("%s: видимость импортёру не %v, %v", tc.name, tc.returned, err)
		}
		if err := f.repo.ReleaseMarkingFile(f.ctx, file.ID, importer.ID); !errors.Is(err, tc.release) {
			t.Errorf("%s: отказ %v, ждали %v", tc.name, err, tc.release)
		}
		if got, err = f.repo.MarkingFile(f.ctx, file.ID); err != nil || tc.assignee != nil && (got.AssigneeID == nil) != (tc.release == nil) {
			t.Errorf("%s: после отказа импортёр %v, %v", tc.name, got.AssigneeID, err)
		}
	}
}
