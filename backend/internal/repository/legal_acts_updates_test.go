package repository

import (
	"context"
	"errors"
	"os"
	"testing"
)

// Одобрение редакции (на настоящей базе: TEST_DATABASE_URL, иначе тест пропускается): pending становится
// действующей, прежняя действующая — superseded; повторное решение и отклонение не-pending — ошибка;
// подтверждённый код прошлой редакции снимает needs_review и попадает в ApprovedSuggestions.
func TestApproveLegalActRevision(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	actID, err := repo.SaveLegalAct(ctx, LegalAct{RegistryID: "test-approve", AdiletCode: "TEST000001", Role: "main", Kind: "list", Scope: "import", ParseOptions: JSON("{}")})
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM legal_acts WHERE id = ?", actID)
	first, _, err := repo.SaveLegalActRevision(ctx, LegalActRevision{ActID: actID, Source: "adilet", SourceURL: "x", SHA256: "a", Content: "старый", ParseReport: JSON("{}"), Diff: JSON("{}")},
		[]MeasureItem{{CodePrefix: "9999999901", ItemText: "старый код", SourceQuote: "q", NeedsReview: true, SuggestedCodes: TextArray{"9999999900"}, SuggestionStatus: "proposed"}}, true, false)
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := repo.SaveLegalActRevision(ctx, LegalActRevision{ActID: actID, Source: "adilet", SourceURL: "x", SHA256: "b", Content: "новый", ParseReport: JSON("{}"), Diff: JSON("{}")}, nil, true, false)
	if err != nil {
		t.Fatal(err)
	}
	if revision, _ := repo.LegalActRevisionByID(ctx, second); revision.Status != "pending" {
		t.Fatalf("вторая редакция при действующей должна ждать одобрения: %s", revision.Status)
	}
	var userID int64
	repo.db.Raw("SELECT id FROM users ORDER BY id LIMIT 1").Scan(&userID)
	if userID == 0 {
		t.Skip("в базе нет сотрудников")
	}
	if err := repo.ApproveLegalActRevision(ctx, second, userID); err != nil {
		t.Fatal(err)
	}
	old, _ := repo.LegalActRevisionByID(ctx, first)
	current, _ := repo.LegalActRevisionByID(ctx, second)
	var act LegalAct
	repo.db.First(&act, actID)
	if old.Status != "superseded" || current.Status != "approved" || act.ActiveRevisionID == nil || *act.ActiveRevisionID != second {
		t.Fatalf("statuses: %s %s active %v", old.Status, current.Status, act.ActiveRevisionID)
	}
	if err := repo.ApproveLegalActRevision(ctx, second, userID); !errors.Is(err, ErrRevisionNotPending) {
		t.Errorf("повторное одобрение: %v", err)
	}
	if err := repo.RejectLegalActRevision(ctx, first, userID); !errors.Is(err, ErrRevisionNotPending) {
		t.Errorf("отклонение superseded: %v", err)
	}
	if updated, err := repo.ApplySuggestion(ctx, "9999999901", "9999999900", false); err != nil || updated == 0 {
		t.Fatalf("apply suggestion: %d %v", updated, err)
	}
	approved, err := repo.ApprovedSuggestions(ctx)
	if err != nil || len(approved["9999999901"]) != 1 || approved["9999999901"][0] != "9999999900" {
		t.Errorf("approved suggestions: %v %v", approved, err)
	}
	var stillReview int64
	repo.db.Model(&MeasureItem{}).Where("revision_id = ? AND needs_review", first).Count(&stillReview)
	if stillReview != 0 {
		t.Errorf("needs_review после подтверждения: %d", stillReview)
	}
}

// Список «Локальная база актов»: по коду — акты со строкой на начало кода или глубже него, по названию — ILIKE.
func TestLegalActRows(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	actID, err := repo.SaveLegalAct(ctx, LegalAct{RegistryID: "test-rows", AdiletCode: "TEST000002", Title: "Тестовый перечень Зюзя", Role: "main", Kind: "list", Scope: "import", ParseOptions: JSON("{}")})
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM legal_acts WHERE id = ?", actID)
	_, _, err = repo.SaveLegalActRevision(ctx, LegalActRevision{ActID: actID, Source: "adilet", SourceURL: "x", SHA256: "rows", Content: "текст", ParseReport: JSON("{}"), Diff: JSON("{}")},
		[]MeasureItem{{CodePrefix: "999988", ItemText: "товар", SourceQuote: "q", NeedsReview: true}}, true, false)
	if err != nil {
		t.Fatal(err)
	}
	has := func(code, text string) bool {
		rows, err := repo.LegalActRows(ctx, code, text)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			if row.ID == actID {
				return row.Items == 1 && row.NeedsReview == 1
			}
		}
		return false
	}
	for code, want := range map[string]bool{"9999881234": true, "9999": true, "999988": true, "9999890000": false} {
		if has(code, "") != want {
			t.Errorf("код %s: want %v", code, want)
		}
	}
	if !has("", "зюзя") || has("", "нет такого") {
		t.Error("поиск по названию")
	}
}

// Настройка приложения: нет строки — "", повторная запись заменяет значение.
func TestSaveSetting(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	defer repo.db.Exec("DELETE FROM app_settings WHERE key = 'test_setting'")
	if value, err := repo.Setting(ctx, "test_setting"); err != nil || value != "" {
		t.Fatalf("нет настройки: %q %v", value, err)
	}
	var userID int64
	repo.db.Raw("SELECT id FROM users ORDER BY id LIMIT 1").Scan(&userID)
	if userID == 0 {
		t.Skip("в базе нет сотрудников")
	}
	for _, want := range []string{"local", "tnved"} {
		if err := repo.SaveSetting(ctx, "test_setting", want, userID); err != nil {
			t.Fatal(err)
		}
		if value, _ := repo.Setting(ctx, "test_setting"); value != want {
			t.Errorf("want %q, got %q", want, value)
		}
	}
}
