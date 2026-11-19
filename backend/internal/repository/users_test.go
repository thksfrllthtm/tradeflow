package repository

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

// Перед созданием сессии удаляются истёкшие (всех сотрудников), затем вставляется новая.
func TestCreateSessionDeletesExpiredSessionsFirst(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	// Транзакция по умолчанию для Create/Delete требует соединения даже в DryRun.
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	if err := repo.CreateSession(context.Background(), "token", 7, time.Now().Add(time.Hour)); err != nil && !errors.Is(err, gorm.ErrDryRunModeUnsupported) {
		t.Fatal(err)
	}
	if len(recorder.sql) != 2 {
		t.Fatalf("ожидалось 2 запроса, получено %d: %v", len(recorder.sql), recorder.sql)
	}
	cleanup, insert := recorder.sql[0], recorder.sql[1]
	if !strings.HasPrefix(cleanup, `DELETE FROM "sessions" WHERE expires_at <`) || strings.Contains(cleanup, "user_id") {
		t.Errorf("уборка должна удалять истёкшие сессии всех сотрудников:\n%s", cleanup)
	}
	if !strings.HasPrefix(insert, `INSERT INTO "sessions"`) {
		t.Errorf("второй запрос — вставка сессии:\n%s", insert)
	}
}

// На настоящей базе (TEST_DATABASE_URL, иначе тест пропускается): вход одного сотрудника удаляет
// истёкшую сессию другого, живая сессия другого остаётся.
func TestCreateSessionRemovesExpiredSessionOfOtherUser(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL не задан")
	}
	repo, err := Open(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	suffix := time.Now().Format("20060102150405.000000000")
	other, err := repo.CreateUser(ctx, "session-other-"+suffix+"@test.kz", "hash")
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM users WHERE id = ?", other.ID)
	me, err := repo.CreateUser(ctx, "session-me-"+suffix+"@test.kz", "hash")
	if err != nil {
		t.Fatal(err)
	}
	defer repo.db.Exec("DELETE FROM users WHERE id = ?", me.ID)

	expired := Session{TokenHash: hashToken("expired-" + suffix), UserID: other.ID, ExpiresAt: time.Now().UTC().Add(-time.Hour)}
	alive := Session{TokenHash: hashToken("alive-" + suffix), UserID: other.ID, ExpiresAt: time.Now().UTC().Add(time.Hour)}
	if err := repo.db.Create(&expired).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Create(&alive).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateSession(ctx, "new-"+suffix, me.ID, time.Now().UTC().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	var count int64
	repo.db.Model(&Session{}).Where("id = ?", expired.ID).Count(&count)
	if count != 0 {
		t.Error("истёкшая сессия другого сотрудника должна быть удалена")
	}
	if user, err := repo.UserBySessionToken(ctx, "alive-"+suffix); err != nil || user.ID != other.ID {
		t.Errorf("живая сессия другого сотрудника должна остаться: %+v %v", user, err)
	}
	if user, err := repo.UserBySessionToken(ctx, "new-"+suffix); err != nil || user.ID != me.ID {
		t.Errorf("новая сессия не находится: %+v %v", user, err)
	}
}
