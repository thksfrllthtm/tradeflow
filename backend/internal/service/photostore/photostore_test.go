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

func TestGetInvalidOrMissingKey(t *testing.T) {
	store := NewMemory()
	for _, key := range []string{"", "../secret", strings.Repeat("A", 64) + ".png", strings.Repeat("a", 64) + ".gif", strings.Repeat("a", 64) + ".png"} {
		if _, _, err := store.Get(context.Background(), key); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", key, err)
		}
	}
}
