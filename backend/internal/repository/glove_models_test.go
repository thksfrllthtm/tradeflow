package repository

import (
	"context"
	"os"
	"testing"
	"time"
)

// Справочник перчаток на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в откатываемой транзакции):
// начальные строки миграции, поиск по ключам, добавление и замена записанной модели.
func TestGloveModels(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	base, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	tx := base.db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() {
		tx.Rollback()
		if sqlDB, err := base.db.DB(); err == nil {
			sqlDB.Close()
		}
	})
	repo, ctx := &Repository{db: tx}, context.Background()
	user, err := repo.CreateUserWithRole(ctx, "gloves-"+time.Now().Format("20060102150405.000000000")+"@test.kz", "hash", "", RoleInvoicer)
	if err != nil {
		t.Fatal(err)
	}
	before, err := repo.GloveModels(ctx)
	if err != nil || len(before) < 99 {
		t.Fatalf("справочник: %d строк, %v", len(before), err)
	}
	seed, err := repo.GloveModelsByKeys(ctx, []string{"888", "k点", "тест-нет"})
	if err != nil || len(seed) != 2 || seed[0].ModelKey != "888" || seed[0].Brand != "888" || seed[0].UpdatedAt.IsZero() {
		t.Fatalf("по ключам: %+v, %v", seed, err)
	}
	if none, err := repo.GloveModelsByKeys(ctx, nil); err != nil || len(none) != 0 {
		t.Errorf("без ключей: %+v, %v", none, err)
	}

	old := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := tx.Exec("UPDATE glove_models SET updated_at = ? WHERE model_key = '888'", old).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.UpsertGloveModels(ctx, nil); err != nil {
		t.Errorf("пустой список: %v", err)
	}
	if err := repo.UpsertGloveModels(ctx, []GloveModel{
		{ModelKey: "888", Model: "888 ", Name: "новое", Code: "6116102000", UpdatedBy: &user.ID},
		{ModelKey: "тест-новая", Model: "Тест-новая", Name: "имя", Code: "6116990000", Brand: "B", UpdatedBy: &user.ID},
	}); err != nil {
		t.Fatal(err)
	}
	got, err := repo.GloveModelsByKeys(ctx, []string{"888", "тест-новая"})
	if err != nil || len(got) != 2 {
		t.Fatalf("после записи: %+v, %v", got, err)
	}
	if row := got[0]; row.Model != "888 " || row.Name != "новое" || row.Code != "6116102000" || row.Brand != "" || row.UpdatedBy == nil || *row.UpdatedBy != user.ID ||
		time.Since(row.UpdatedAt) > time.Hour {
		t.Errorf("заменённая: %+v", row)
	}
	if row := got[1]; row.Model != "Тест-новая" || row.Brand != "B" || row.UpdatedAt.IsZero() {
		t.Errorf("новая: %+v", row)
	}
	if after, err := repo.GloveModels(ctx); err != nil || len(after) != len(before)+1 {
		t.Errorf("справочник после записи: %d строк, %v", len(after), err)
	}
}
