package repository

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"slices"
	"testing"
	"time"
)

// Партии перчаток и их файлы на настоящей базе (TEST_DATABASE_URL, иначе тест пропускается; всё — в откатываемой
// транзакции): в списке только сметы с блоком gloves, свои или все, новые сверху и без тяжёлых частей снимков; файл того же
// вида заменяется; вместе со сметой удаляются и файлы.
func TestGloveBatches(t *testing.T) {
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
	var users []int64
	for _, name := range []string{"a", "b"} {
		user, err := repo.CreateUserWithRole(ctx, "glove-batches-"+name+time.Now().Format("20060102150405.000000000")+"@test.kz", "hash", "", RoleInvoicer)
		if err != nil {
			t.Fatal(err)
		}
		users = append(users, user.ID)
	}
	estimate := func(userID int64, input, result string) int64 {
		t.Helper()
		now := time.Now().UTC()
		row, err := repo.CreateGoodsEstimate(ctx, GoodsEstimate{UserID: userID, Name: "Партия", AssessmentDate: now,
			InputSnapshot: JSON(input), ResultSnapshot: JSON(result), CreatedAt: now, UpdatedAt: now})
		if err != nil {
			t.Fatal(err)
		}
		return row.ID
	}
	first := estimate(users[0], `{"gloves":{"number":"GL-1"},"items":[{"id":"a","places":"2"}],"source":{"rows":[1]}}`,
		`{"items":[{"id":"a"}],"withoutWto":{"items":[]},"totals":{"totalCostUsd":"10.5"}}`)
	for _, input := range []string{`{}`, `{"items":[]}`, `{"gloves":null}`, `{"gloves":"GL-1"}`} {
		estimate(users[0], input, `{}`)
	}
	foreign := estimate(users[1], `{"gloves":{"number":"GL-2"}}`, `{}`)
	last := estimate(users[0], `{"gloves":{"number":"GL-3"}}`, `null`)

	list := func(userID int64) ([]int64, []GoodsEstimate) {
		t.Helper()
		rows, err := repo.GloveBatches(ctx, userID)
		if err != nil {
			t.Fatal(err)
		}
		var ids []int64
		for _, row := range rows {
			if row.UserID == users[0] || row.UserID == users[1] { // в базе могут быть и другие партии
				ids = append(ids, row.ID)
			}
		}
		return ids, rows
	}
	ids, rows := list(users[0])
	if !slices.Equal(ids, []int64{last, first}) || len(rows) != 2 {
		t.Fatalf("свои: %v, ждали %v", ids, []int64{last, first})
	}
	if ids, _ := list(users[1]); !slices.Equal(ids, []int64{foreign}) {
		t.Errorf("второй сотрудник: %v, ждали %d", ids, foreign)
	}
	if ids, _ := list(AllUsers); !slices.Equal(ids, []int64{last, foreign, first}) {
		t.Errorf("все: %v, ждали %v", ids, []int64{last, foreign, first})
	}
	if ids, rows := list(0); len(rows) != 0 {
		t.Errorf("сотрудник 0: %v", ids)
	}
	sameJSON := func(name string, got JSON, want string) {
		t.Helper()
		var a, b any
		if json.Unmarshal(got, &a) != nil || json.Unmarshal([]byte(want), &b) != nil || !reflect.DeepEqual(a, b) {
			t.Errorf("%s: %s, ждали %s", name, got, want)
		}
	}
	sameJSON("ввод без source", rows[1].InputSnapshot, `{"gloves":{"number":"GL-1"},"items":[{"id":"a","places":"2"}]}`)
	sameJSON("результат без строк", rows[1].ResultSnapshot, `{"totals":{"totalCostUsd":"10.5"}}`)
	sameJSON("результат null", rows[0].ResultSnapshot, `{}`)

	if files, err := repo.GloveBatchFiles(ctx, first); err != nil || files == nil || len(files) != 0 {
		t.Errorf("файлов ещё нет: %+v, %v", files, err)
	}
	if _, err := repo.GloveBatchFile(ctx, first, "detail"); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет файла: %v", err)
	}
	for _, files := range [][]GloveBatchFile{
		{{first, "wagon", "вагон.xls", 3, []byte{0, 1, 0xff}}, {first, "detail", "старый.xlsx", 3, []byte("old")}},
		{{first, "detail", "новый.xlsx", 4, []byte("new!")}},
		{{last, "detail", "другая.xlsx", 5, []byte("other")}},
	} {
		if err := repo.UpsertGloveBatchFiles(ctx, files); err != nil {
			t.Fatal(err)
		}
	}
	files, err := repo.GloveBatchFiles(ctx, first)
	if want := []GloveBatchFile{{first, "detail", "новый.xlsx", 4, nil}, {first, "wagon", "вагон.xls", 3, nil}}; err != nil || !reflect.DeepEqual(files, want) {
		t.Errorf("список файлов: %+v, %v", files, err)
	}
	for _, want := range []GloveBatchFile{
		{first, "detail", "новый.xlsx", 4, []byte("new!")}, {first, "wagon", "вагон.xls", 3, []byte{0, 1, 0xff}}, {last, "detail", "другая.xlsx", 5, []byte("other")},
	} {
		if got, err := repo.GloveBatchFile(ctx, want.EstimateID, want.Kind); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("файл: %+v, %v, ждали %+v", got, err, want)
		}
	}

	if err := repo.DeleteGoodsEstimate(ctx, first, users[0]); err != nil {
		t.Fatal(err)
	}
	if files, err := repo.GloveBatchFiles(ctx, first); err != nil || len(files) != 0 {
		t.Errorf("после удаления сметы остались файлы: %+v, %v", files, err)
	}
	if files, err := repo.GloveBatchFiles(ctx, last); err != nil || len(files) != 1 {
		t.Errorf("файлы другой партии: %+v, %v", files, err)
	}
}
