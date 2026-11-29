package photostore

import (
	"context"
	"errors"
	"strings"
	"testing"
)

const (
	pngDataURL  = "data:image/png;base64,iVBORw0KGgo="
	jpegDataURL = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
)

// Data URL сохраняется по хешу содержимого: то же фото — та же ссылка, обратно — тот же data URL.
func TestPutAndDataURLRoundTrip(t *testing.T) {
	ctx := context.Background()
	store := NewMemory()
	for _, dataURL := range []string{pngDataURL, jpegDataURL} {
		ref, err := store.Put(ctx, dataURL)
		if err != nil {
			t.Fatal(err)
		}
		if !IsRef(ref) {
			t.Fatalf("не ссылка: %q", ref)
		}
		again, err := store.Put(ctx, dataURL)
		if err != nil || again != ref {
			t.Fatalf("повтор: %q %v, ждали %q", again, err, ref)
		}
		if same, err := store.Put(ctx, ref); err != nil || same != ref {
			t.Fatalf("ссылка должна вернуться как есть: %q %v", same, err)
		}
		back, err := store.DataURL(ctx, ref)
		if err != nil || back != dataURL {
			t.Fatalf("обратно: %q %v", back, err)
		}
		if same, _ := store.DataURL(ctx, dataURL); same != dataURL {
			t.Fatalf("data URL должен вернуться как есть: %q", same)
		}
	}
	if ref, _ := store.Put(ctx, jpegDataURL); !strings.HasSuffix(ref, ".jpg") {
		t.Fatalf("расширение JPEG: %q", ref)
	}
}

func TestPutRejectsNonImages(t *testing.T) {
	store := NewMemory()
	for _, value := range []string{"", "https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,не base64", "/api/photos/abc.png"} {
		if _, err := store.Put(context.Background(), value); err == nil {
			t.Fatalf("%q: ждали ошибку", value)
		}
	}
	// GIF и WebP не загружаются, а остаются в БД как есть.
	if got, err := store.Put(context.Background(), "data:image/gif;base64,R0lGOD=="); err != nil || got != "data:image/gif;base64,R0lGOD==" {
		t.Fatalf("GIF: %q, %v", got, err)
	}
}

// Без R2 (и nil) хранилище ничего не меняет: data URL остаются в БД.
func TestDisabledStorePassesThrough(t *testing.T) {
	disabled, err := New(Config{})
	if err != nil {
		t.Fatal(err)
	}
	for _, store := range []*Store{disabled, nil} {
		for _, value := range []string{pngDataURL, "что угодно"} {
			if got, err := store.Put(context.Background(), value); err != nil || got != value {
				t.Fatalf("Put(%q) = %q, %v", value, got, err)
			}
		}
		if _, _, err := store.Get(context.Background(), strings.Repeat("a", 64)+".png"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("Get: %v", err)
		}
	}
}

func TestListAndDelete(t *testing.T) {
	ctx := context.Background()
	store := NewMemory()
	ref, _ := store.Put(ctx, pngDataURL)
	key := strings.TrimPrefix(ref, RefPrefix)
	list, err := store.List(ctx)
	if err != nil || len(list) != 1 || list[0].Key != key || list[0].LastModified.IsZero() {
		t.Fatalf("List: %+v %v", list, err)
	}
	if err := store.Delete(ctx, "../secret"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete чужого ключа: %v", err)
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if list, _ := store.List(ctx); len(list) != 0 {
		t.Fatalf("после удаления: %+v", list)
	}
	if !store.Enabled() || (*Store)(nil).Enabled() || (&Store{}).Enabled() {
		t.Fatal("Enabled")
	}
}

// Исходник маркировок: ключ marking/<id>-<случайное>.<расширение>, разный при каждой записи; Get фото его не отдаёт;
// чтение и удаление — только своими методами; выключенное хранилище — пустой ключ и «нет».
func TestMarkingSource(t *testing.T) {
	ctx := context.Background()
	store := NewMemory()
	key, err := store.PutMarkingSource(ctx, 12, "Заказ.XLS", strings.NewReader("excel"), int64(len("excel")))
	if err != nil || !markingKeyPattern.MatchString(key) || !strings.HasPrefix(key, "marking/12-") || !strings.HasSuffix(key, ".xls") {
		t.Fatalf("key %q, %v", key, err)
	}
	if again, _ := store.PutMarkingSource(ctx, 12, "Заказ.xls", strings.NewReader("excel"), int64(len("excel"))); again == key {
		t.Fatalf("ключ предсказуем: %q", again)
	}
	if _, err := store.PutMarkingSource(ctx, 12, "заказ.csv", strings.NewReader("x"), int64(len("x"))); err == nil {
		t.Fatal("не Excel: ждали ошибку")
	}
	if data, err := store.MarkingSource(ctx, key); err != nil || string(data) != "excel" {
		t.Fatalf("MarkingSource: %q %v", data, err)
	}
	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get фото отдал исходник: %v", err)
	}
	if err := store.Delete(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete фото удалил исходник: %v", err)
	}
	for _, bad := range []string{"marking/../x.xlsx", "marking/1-abc.xlsx", strings.Repeat("a", 64) + ".png"} {
		if _, err := store.MarkingSource(ctx, bad); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", bad, err)
		}
	}
	if err := store.DeleteMarkingSource(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := store.MarkingSource(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("после удаления: %v", err)
	}

	disabled, _ := New(Config{})
	if key, err := disabled.PutMarkingSource(ctx, 1, "заказ.xlsx", strings.NewReader("x"), int64(len("x"))); key != "" || err != nil {
		t.Fatalf("выключенное: %q %v", key, err)
	}
	if _, err := disabled.MarkingSource(ctx, "marking/1-"+strings.Repeat("a", 32)+".xlsx"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("выключенное чтение: %v", err)
	}
}

func TestGetInvalidOrMissingKey(t *testing.T) {
	store := NewMemory()
	for _, key := range []string{"", "../secret", strings.Repeat("A", 64) + ".png", strings.Repeat("a", 64) + ".gif", strings.Repeat("a", 64) + ".png"} {
		if _, _, err := store.Get(context.Background(), key); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", key, err)
		}
	}
}
