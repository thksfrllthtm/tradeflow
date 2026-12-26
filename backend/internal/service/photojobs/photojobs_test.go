package photojobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

const (
	pngDataURL  = "data:image/png;base64,iVBORw0KGgo="
	jpegDataURL = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
	webpDataURL = "data:image/webp;base64,UklGRg=="
	brokenJPEG  = "data:image/jpeg;base64,не base64"
)

var existingRef = photostore.RefPrefix + strings.Repeat("a", 64) + ".png"

// JPEG и PNG уходят в R2 и становятся ссылками на своих местах; ссылки, WebP и испорченные data URL не меняются.
func TestConvertPhotosKeepsOrder(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	raw, _ := json.Marshal([]string{jpegDataURL, existingRef, webpDataURL, pngDataURL, brokenJPEG})
	converted, changed, err := convertPhotos(ctx, store, raw)
	if err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	var photos []string
	if err := json.Unmarshal(converted, &photos); err != nil {
		t.Fatal(err)
	}
	jpegRef, _ := store.Put(ctx, jpegDataURL)
	pngRef, _ := store.Put(ctx, pngDataURL)
	want := []string{jpegRef, existingRef, webpDataURL, pngRef, brokenJPEG}
	if fmt.Sprint(photos) != fmt.Sprint(want) {
		t.Fatalf("photos = %v, ждали %v", photos, want)
	}
	if back, err := store.DataURL(ctx, photos[3]); err != nil || back != pngDataURL {
		t.Fatalf("PNG в хранилище: %q %v", back, err)
	}
}

func TestConvertPhotosNothingToChange(t *testing.T) {
	for _, photos := range [][]string{{}, {existingRef, webpDataURL}, {brokenJPEG}} {
		raw, _ := json.Marshal(photos)
		if _, changed, err := convertPhotos(context.Background(), photostore.NewMemory(), raw); changed || err != nil {
			t.Fatalf("%v: changed=%v err=%v", photos, changed, err)
		}
	}
	if _, changed, err := convertPhotos(context.Background(), photostore.NewMemory(), repository.JSON("null")); changed || err != nil {
		t.Fatalf("null: changed=%v err=%v", changed, err)
	}
}

// Ошибка R2 — ошибка прохода (строка не меняется, проход останавливается).
func TestConvertPhotosStopsOnStoreError(t *testing.T) {
	errR2 := errors.New("R2 недоступен")
	raw, _ := json.Marshal([]string{existingRef, jpegDataURL})
	if _, changed, err := convertPhotos(context.Background(), photostore.NewFailing(errR2), raw); !errors.Is(err, errR2) || changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
}

func key(n int) string { return fmt.Sprintf("%064x.jpg", n) }

func objects(count int, modified time.Time) []photostore.Object {
	list := make([]photostore.Object, count)
	for i := range list {
		list[i] = photostore.Object{Key: key(i), LastModified: modified}
	}
	return list
}

func TestOrphanKeys(t *testing.T) {
	now := time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC)
	old, fresh := now.Add(-49*time.Hour), now.Add(-47*time.Hour)
	list := []photostore.Object{
		{Key: key(1), LastModified: old},   // мусор
		{Key: key(2), LastModified: old},   // есть ссылка
		{Key: key(3), LastModified: fresh}, // свежее: может быть ещё не сохранено
		{Key: "readme.txt", LastModified: old},
	}
	got, err := orphanKeys(list, map[string]bool{key(2): true}, now, isPhotoKey)
	if err != nil || fmt.Sprint(got) != fmt.Sprint([]string{key(1)}) {
		t.Fatalf("got %v, %v", got, err)
	}

	// Предохранитель: больше 50 и больше 20% всех — ничего не удаляется.
	list = objects(300, old)
	referenced := map[string]bool{}
	for i := 61; i < 300; i++ {
		referenced[key(i)] = true
	}
	if got, err := orphanKeys(list, referenced, now, isPhotoKey); err == nil || got != nil {
		t.Fatalf("61 из 300: ждали предохранитель, got %d, %v", len(got), err)
	}
	// 51 из 300 (17%) и 50 из 100 (50%, но не больше 50) — удаляются.
	for i := 51; i <= 60; i++ {
		referenced[key(i)] = true
	}
	if got, err := orphanKeys(list, referenced, now, isPhotoKey); err != nil || len(got) != 51 {
		t.Fatalf("51 из 300: got %d, %v", len(got), err)
	}
	if got, err := orphanKeys(objects(100, old), map[string]bool{}, now, isPhotoKey); err == nil {
		t.Fatalf("100 из 100: ждали предохранитель, got %d", len(got))
	}
	half := map[string]bool{}
	for i := 50; i < 100; i++ {
		half[key(i)] = true
	}
	if got, err := orphanKeys(objects(100, old), half, now, isPhotoKey); err != nil || len(got) != 50 {
		t.Fatalf("50 из 100: got %d, %v", len(got), err)
	}
}

func TestCollectGarbage(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	kept, _ := store.Put(ctx, jpegDataURL)
	orphan, _ := store.Put(ctx, pngDataURL)
	keptKey, orphanKey := strings.TrimPrefix(kept, photostore.RefPrefix), strings.TrimPrefix(orphan, photostore.RefPrefix)
	later := time.Now().Add(72 * time.Hour)

	// Ссылки из БД прочитать не удалось — ничего не удаляется.
	failing := func(context.Context) (map[string]bool, error) { return nil, errors.New("БД недоступна") }
	if deleted, err := collectGarbage(ctx, store, failing, later); err == nil || deleted != 0 {
		t.Fatalf("deleted=%d err=%v", deleted, err)
	}
	if list, _ := store.List(ctx); len(list) != 2 {
		t.Fatalf("после ошибки БД осталось %d", len(list))
	}

	// Сразу после загрузки — фото свежие, не удаляются.
	referenced := func(context.Context) (map[string]bool, error) { return map[string]bool{keptKey: true}, nil }
	if deleted, err := collectGarbage(ctx, store, referenced, time.Now()); err != nil || deleted != 0 {
		t.Fatalf("свежие: deleted=%d err=%v", deleted, err)
	}

	if deleted, err := collectGarbage(ctx, store, referenced, later); err != nil || deleted != 1 {
		t.Fatalf("deleted=%d err=%v", deleted, err)
	}
	if _, _, err := store.Get(ctx, orphanKey); !errors.Is(err, photostore.ErrNotFound) {
		t.Fatalf("мусор не удалён: %v", err)
	}
	if _, _, err := store.Get(ctx, keptKey); err != nil {
		t.Fatalf("нужное фото удалено: %v", err)
	}
}

// markingSource — содержимое исходника маркировок через MarkingSourceFile.
func markingSource(ctx context.Context, store *photostore.Store, key string) ([]byte, error) {
	source, size, release, err := store.MarkingSourceFile(ctx, key)
	if err != nil {
		return nil, err
	}
	defer release()
	return io.ReadAll(io.NewSectionReader(source, 0, size))
}

// Исходники маркировок marking/… — не фото: сборка мусора их не удаляет (ссылок на них в photos нет).
func TestCollectGarbageKeepsMarkingSources(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	source, err := store.PutMarkingSource(ctx, 7, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
	if err != nil || !strings.HasPrefix(source, "marking/7-") {
		t.Fatalf("key %q, %v", source, err)
	}
	orphan, _ := store.Put(ctx, pngDataURL)
	none := func(context.Context) (map[string]bool, error) { return map[string]bool{}, nil }
	if deleted, err := collectGarbage(ctx, store, none, time.Now().Add(72*time.Hour)); err != nil || deleted != 1 {
		t.Fatalf("deleted=%d err=%v", deleted, err)
	}
	if _, _, err := store.Get(ctx, strings.TrimPrefix(orphan, photostore.RefPrefix)); !errors.Is(err, photostore.ErrNotFound) {
		t.Fatalf("мусор не удалён: %v", err)
	}
	if data, err := markingSource(ctx, store, source); err != nil || string(data) != "excel" {
		t.Fatalf("исходник маркировок удалён: %q %v", data, err)
	}
}

// Предохранитель считает долю только среди фото: много исходников маркировок его не ослабляют.
func TestOrphanKeysShareCountsOnlyPhotos(t *testing.T) {
	now := time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC)
	list := objects(100, now.Add(-49*time.Hour))
	for i := range 1000 {
		list = append(list, photostore.Object{Key: fmt.Sprintf("marking/%d-%032x.xlsx", i, i), LastModified: now.Add(-49 * time.Hour)})
	}
	if got, err := orphanKeys(list, map[string]bool{}, now, isPhotoKey); err == nil {
		t.Fatalf("100 фото из 100 без ссылок: ждали предохранитель, got %d", len(got))
	}
}

// Фото добавленных строк в заказах маркировок: фото, на которое ссылается строка, остаётся сколько угодно, без ссылки
// (заменили, удалили строку) — удаляется, но не раньше порога; сборка мусора фото товаров их не трогает.
func TestCollectMarkingGarbageRowPhotos(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	put := func(name string) string {
		key, err := store.PutMarkingSource(ctx, 1, name, strings.NewReader("фото"), int64(len("фото")))
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	source, jpg, png := put("заказ.xlsx"), put("photo.jpg"), put("photo.png")
	oldJPG, oldPNG := put("photo.jpg"), put("photo.png")
	referenced := func(context.Context) (map[string]bool, error) {
		return map[string]bool{source: true, jpg: true, png: true}, nil
	}
	later := time.Now().Add(72 * time.Hour)
	if deleted, err := collectMarkingGarbage(ctx, store, referenced, time.Now()); err != nil || deleted != 0 {
		t.Fatalf("свежие: deleted=%d err=%v", deleted, err)
	}
	none := func(context.Context) (map[string]bool, error) { return map[string]bool{}, nil }
	if deleted, err := collectGarbage(ctx, store, none, later); err != nil || deleted != 0 {
		t.Fatalf("проход фото товаров: deleted=%d err=%v", deleted, err)
	}
	// Ссылки не прочитались — не удаляется ничего.
	broken := func(context.Context) (map[string]bool, error) { return nil, errors.New("db down") }
	if deleted, err := collectMarkingGarbage(ctx, store, broken, later); err == nil || deleted != 0 {
		t.Fatalf("без ссылок: deleted=%d err=%v", deleted, err)
	}
	if deleted, err := collectMarkingGarbage(ctx, store, referenced, later); err != nil || deleted != 2 {
		t.Fatalf("deleted=%d err=%v", deleted, err)
	}
	for key, kept := range map[string]bool{source: true, jpg: true, png: true, oldJPG: false, oldPNG: false} {
		if _, err := markingSource(ctx, store, key); (err == nil) != kept {
			t.Errorf("%s: остался %v, ждали %v", key, err == nil, kept)
		}
	}
}

// Сироты исходников маркировок: без записи и старше порога — удаляются; свежие и со ссылкой из marking_files — нет;
// фото проход маркировок не трогает.
func TestCollectMarkingGarbage(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	put := func(id int64) string {
		key, err := store.PutMarkingSource(ctx, id, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	kept, orphan := put(1), put(2)
	photo, _ := store.Put(ctx, pngDataURL)
	referenced := func(context.Context) (map[string]bool, error) { return map[string]bool{kept: true}, nil }

	if deleted, err := collectMarkingGarbage(ctx, store, referenced, time.Now()); err != nil || deleted != 0 {
		t.Fatalf("свежие: deleted=%d err=%v", deleted, err)
	}
	if deleted, err := collectMarkingGarbage(ctx, store, referenced, time.Now().Add(72*time.Hour)); err != nil || deleted != 1 {
		t.Fatalf("deleted=%d err=%v", deleted, err)
	}
	if _, err := markingSource(ctx, store, orphan); !errors.Is(err, photostore.ErrNotFound) {
		t.Fatalf("сирота не удалена: %v", err)
	}
	if _, err := markingSource(ctx, store, kept); err != nil {
		t.Fatalf("исходник со ссылкой удалён: %v", err)
	}
	if _, _, err := store.Get(ctx, strings.TrimPrefix(photo, photostore.RefPrefix)); err != nil {
		t.Fatalf("фото удалено проходом маркировок: %v", err)
	}
}

// Предохранитель исходников считается отдельно от фото: много фото со ссылками его не ослабляют.
func TestOrphanMarkingKeysSafetyGuard(t *testing.T) {
	now := time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC)
	old := now.Add(-49 * time.Hour)
	list := objects(1000, old)
	referenced := map[string]bool{}
	for _, object := range list {
		referenced[object.Key] = true
	}
	for i := range 100 {
		list = append(list, photostore.Object{Key: fmt.Sprintf("marking/%d-%032x.xlsx", i, i), LastModified: old})
	}
	if got, err := orphanKeys(list, referenced, now, photostore.IsMarkingKey); err == nil {
		t.Fatalf("100 исходников из 100 без ссылок: ждали предохранитель, got %d", len(got))
	}
	for i := range 50 {
		referenced[fmt.Sprintf("marking/%d-%032x.xlsx", i, i)] = true
	}
	if got, err := orphanKeys(list, referenced, now, photostore.IsMarkingKey); err != nil || len(got) != 50 {
		t.Fatalf("50 из 100: got %d, %v", len(got), err)
	}
}
