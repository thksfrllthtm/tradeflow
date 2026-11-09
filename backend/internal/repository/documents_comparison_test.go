package repository

import (
	"context"
	"os"
	"testing"
)

// Готовность к переезду (на настоящей базе: TEST_DATABASE_URL): полные сравнения без ошибок, случаи «нужно у
// справки, нет у локальной базы», разбор с заменой вердикта.
func TestMigrationReadiness(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	var userID int64
	repo.db.Raw("SELECT id FROM users ORDER BY id LIMIT 1").Scan(&userID)
	if userID == 0 {
		t.Skip("в базе нет сотрудников")
	}
	before, err := repo.MigrationReadiness(ctx)
	if err != nil {
		t.Fatal(err)
	}
	id, err := repo.SaveDocumentsComparison(ctx, DocumentsComparison{Code: "9999999999", FullRun: true, NeedsTNVEDOnly: 2, Acts: JSON("[]"),
		Differences: JSON(`[{"key":"1/2020|dc","type":"needs_tnved_only"},{"key":"2/2020|cc","type":"needs_tnved_only"}]`)})
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM documents_comparison WHERE id = ?", id)
	if err := repo.SaveComparisonReview(ctx, id, "1/2020|dc", "local_wrong", userID); err != nil {
		t.Fatal(err)
	}
	// Повторная отметка заменяет прежнюю.
	if err := repo.SaveComparisonReview(ctx, id, "1/2020|dc", "tnved_wrong", userID); err != nil {
		t.Fatal(err)
	}
	after, err := repo.MigrationReadiness(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if after.FullComparisons != before.FullComparisons+1 || after.NeedsTNVEDOnly != before.NeedsTNVEDOnly+2 || after.Reviewed != before.Reviewed+1 ||
		after.TNVEDWrong != before.TNVEDWrong+1 || after.LocalWrong != before.LocalWrong {
		t.Errorf("readiness: before %+v after %+v", before, after)
	}
	reviews, err := repo.ComparisonReviews(ctx, id)
	if err != nil || reviews["1/2020|dc"] != "tnved_wrong" || len(reviews) != 1 {
		t.Errorf("reviews: %v %v", reviews, err)
	}
}
