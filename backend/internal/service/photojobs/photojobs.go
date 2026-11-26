// Package photojobs — фоновые задачи фото в R2: однократный перенос старых data URL из БД в R2 и ежедневная
// сборка мусора (фото в R2, на которые не ссылается ни одна строка БД). Работают только при настроенном R2.
package photojobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

const (
	// migrateBatch — строк за запрос: в строке сметы до 20 фото, на Render всего 512 МБ.
	migrateBatch = 5
	gcFirstDelay = 10 * time.Minute
	gcInterval   = 24 * time.Hour
	// gcMinAge — свежие фото не удаляются: загруженное фото попадает в БД при сохранении, чуть позже.
	gcMinAge = 48 * time.Hour
	// Предохранитель: удалить больше gcMaxShare всех фото и больше gcMaxCount — похоже на чужую или пустую БД
	// (локальная БД с бакетом прода), удаление не выполняется.
	gcMaxShare = 0.2
	gcMaxCount = 50
)

// Start запускает перенос data URL в R2 (сразу) и сборку мусора (через 10 минут, затем раз в сутки).
func Start(ctx context.Context, repo *repository.Repository, store *photostore.Store) {
	if !store.Enabled() {
		return
	}
	go Migrate(ctx, repo, store)
	go func() {
		timer := time.NewTimer(gcFirstDelay)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			if _, err := collectGarbage(ctx, store, repo.ReferencedPhotoKeys, time.Now()); err != nil {
				log.Printf("photo gc: %v", err)
			}
			timer.Reset(gcInterval)
		}
	}()
}

// Migrate переносит data URL JPEG/PNG из photos трёх таблиц в R2 (один проход). Ошибка R2 останавливает проход:
// он идемпотентен и продолжится при следующем запуске сервера.
func Migrate(ctx context.Context, repo *repository.Repository, store *photostore.Store) {
	for _, table := range repository.PhotoTables {
		moved, err := migrateTable(ctx, repo, store, table)
		log.Printf("photo migrate: %s: %d rows moved to R2", table, moved)
		if err != nil {
			log.Printf("photo migrate: %s: stopped: %v", table, err)
			return
		}
	}
}

func migrateTable(ctx context.Context, repo *repository.Repository, store *photostore.Store, table string) (int, error) {
	var after repository.PhotoRow
	moved := 0
	for {
		rows, err := repo.PhotoRowsWithDataURLs(ctx, table, after, migrateBatch)
		if err != nil || len(rows) == 0 {
			return moved, err
		}
		for _, row := range rows {
			after = repository.PhotoRow{ID: row.ID, ItemID: row.ItemID}
			photos, changed, err := convertPhotos(ctx, store, row.Photos)
			if err != nil {
				return moved, fmt.Errorf("row %d %s: %w", row.ID, row.ItemID, err)
			}
			if !changed {
				continue
			}
			// Строку изменили после чтения — пропускаем: новые фото сохранены уже ссылками.
			if ok, err := repo.ReplacePhotos(ctx, table, row, photos); err != nil {
				return moved, err
			} else if ok {
				moved++
			}
		}
	}
}

// convertPhotos — photos строки с data URL JPEG/PNG, заменёнными ссылками на R2, в том же порядке. Ссылки, WebP,
// GIF, испорченные и нераспознанные строки остаются как есть. changed=false — менять нечего. Ошибка — R2 недоступен.
func convertPhotos(ctx context.Context, store *photostore.Store, raw repository.JSON) (repository.JSON, bool, error) {
	var photos []string
	if json.Unmarshal(raw, &photos) != nil {
		return nil, false, nil
	}
	changed := false
	for index, photo := range photos {
		if !strings.HasPrefix(photo, "data:image/jpeg;base64,") && !strings.HasPrefix(photo, "data:image/png;base64,") {
			continue
		}
		ref, err := store.Put(ctx, photo)
		if errors.Is(err, photostore.ErrInvalidDataURL) {
			continue
		}
		if err != nil {
			return nil, false, err
		}
		photos[index], changed = ref, true
	}
	if !changed {
		return nil, false, nil
	}
	encoded, err := json.Marshal(photos)
	return repository.JSON(encoded), true, err
}

// collectGarbage удаляет из R2 фото, на которые не ссылается БД и которые старше gcMinAge; возвращает число
// удалённых. Список R2 читается до ссылок из БД: фото, сохранённое в БД между ними, не удалится.
func collectGarbage(ctx context.Context, store *photostore.Store, referenced func(context.Context) (map[string]bool, error), now time.Time) (int, error) {
	objects, err := store.List(ctx)
	if err != nil {
		return 0, err
	}
	// Без ссылок из БД нельзя отличить мусор от нужных фото — пропуск.
	keys, err := referenced(ctx)
	if err != nil {
		return 0, fmt.Errorf("referenced keys: %w", err)
	}
	orphans, err := orphanKeys(objects, keys, now)
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, key := range orphans {
		if err := store.Delete(ctx, key); err != nil {
			log.Printf("photo gc: %d objects, %d referenced, deleted %d of %d", len(objects), len(keys), deleted, len(orphans))
			return deleted, err
		}
		deleted++
	}
	log.Printf("photo gc: %d objects, %d referenced, deleted %d", len(objects), len(keys), deleted)
	return deleted, nil
}

// orphanKeys — ключи фото без ссылок из БД и старше gcMinAge (объекты с чужими ключами не трогаются).
// Ошибка — сработал предохранитель: удалять пришлось бы слишком много.
func orphanKeys(objects []photostore.Object, referenced map[string]bool, now time.Time) ([]string, error) {
	var orphans []string
	for _, object := range objects {
		if !referenced[object.Key] && now.Sub(object.LastModified) > gcMinAge && photostore.IsRef(photostore.RefPrefix+object.Key) {
			orphans = append(orphans, object.Key)
		}
	}
	if len(orphans) > gcMaxCount && float64(len(orphans)) > gcMaxShare*float64(len(objects)) {
		return nil, fmt.Errorf("SAFETY GUARD: %d of %d objects unreferenced, nothing deleted (database does not match the bucket?)",
			len(orphans), len(objects))
	}
	return orphans, nil
}
