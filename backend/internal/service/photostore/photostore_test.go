package photostore

import (
	"context"
	"errors"
	"io"
	"os"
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

// markingSource — содержимое исходника маркировок через MarkingSourceFile.
func markingSource(ctx context.Context, store *Store, key string) ([]byte, error) {
	source, size, release, err := store.MarkingSourceFile(ctx, key)
	if err != nil {
		return nil, err
	}
	defer release()
	return io.ReadAll(io.NewSectionReader(source, 0, size))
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
	if data, err := markingSource(ctx, store, key); err != nil || string(data) != "excel" {
		t.Fatalf("MarkingSource: %q %v", data, err)
	}
	// Фото добавленных строк — там же, под такими же ключами; другие картинки не принимаются.
	for name, ext := range map[string]string{"photo.jpg": ".jpg", "Фото.PNG": ".png"} {
		photo, err := store.PutMarkingSource(ctx, 12, name, strings.NewReader("фото"), int64(len("фото")))
		if err != nil || !IsMarkingKey(photo) || !strings.HasPrefix(photo, "marking/12-") || !strings.HasSuffix(photo, ext) {
			t.Fatalf("%s: ключ %q, %v", name, photo, err)
		}
		if data, err := markingSource(ctx, store, photo); err != nil || string(data) != "фото" {
			t.Fatalf("%s: %q %v", name, data, err)
		}
		if _, _, err := store.Get(ctx, photo); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%s: Get фото товаров отдал фото строки: %v", name, err)
		}
	}
	for _, name := range []string{"photo.jpeg", "photo.gif", "photo.svg", "photo", "photo.jpg.exe"} {
		if key, err := store.PutMarkingSource(ctx, 12, name, strings.NewReader("x"), 1); err == nil {
			t.Fatalf("%s принят: %q", name, key)
		}
	}
	hex := strings.Repeat("a", 32)
	for key, want := range map[string]bool{"marking/1-" + hex + ".jpg": true, "marking/1-" + hex + ".png": true, "marking/1-" + hex + ".xlsx": true, "marking/1-" + hex + ".xls": true,
		"marking/1-" + hex + ".jpeg": false, "marking/1-" + hex + ".gif": false, "marking/1-" + hex + ".jpg/x": false, "marking/x-" + hex + ".jpg": false,
		"marking/../" + hex + ".jpg": false, "other/1-" + hex + ".jpg": false, "marking/1-" + hex[1:] + ".png": false, strings.Repeat("a", 64) + ".jpg": false} {
		if IsMarkingKey(key) != want {
			t.Errorf("IsMarkingKey(%q) = %v", key, !want)
		}
	}
	if _, _, err := store.Get(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get фото отдал исходник: %v", err)
	}
	if err := store.Delete(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete фото удалил исходник: %v", err)
	}
	for _, bad := range []string{"marking/../x.xlsx", "marking/1-abc.xlsx", strings.Repeat("a", 64) + ".png"} {
		if _, err := markingSource(ctx, store, bad); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", bad, err)
		}
	}
	if err := store.DeleteMarkingSource(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := markingSource(ctx, store, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("после удаления: %v", err)
	}

	disabled, _ := New(Config{})
	if key, err := disabled.PutMarkingSource(ctx, 1, "заказ.xlsx", strings.NewReader("x"), int64(len("x"))); key != "" || err != nil {
		t.Fatalf("выключенное: %q %v", key, err)
	}
	if _, err := markingSource(ctx, disabled, "marking/1-"+strings.Repeat("a", 32)+".xlsx"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("выключенное чтение: %v", err)
	}
}

// MarkingSourceFile — исходник во временном файле в os.TempDir; release удаляет файл, при ошибке файла не остаётся.
func TestMarkingSourceFile(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, dir)
	}
	left := func() int {
		entries, _ := os.ReadDir(dir)
		return len(entries)
	}
	ctx := context.Background()
	store := NewMemory()
	key, _ := store.PutMarkingSource(ctx, 3, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
	source, size, release, err := store.MarkingSourceFile(ctx, key)
	if err != nil || size != 5 || left() != 1 {
		t.Fatalf("size %d, файлов %d, %v", size, left(), err)
	}
	data := make([]byte, size)
	if _, err := source.ReadAt(data, 0); err != nil || string(data) != "excel" {
		t.Fatalf("содержимое %q %v", data, err)
	}
	release()
	if left() != 0 {
		t.Fatal("release не удалил временный файл")
	}
	errR2 := errors.New("R2 недоступен")
	for name, store := range map[string]*Store{"нет объекта": NewMemory(), "сбой R2": NewFailing(errR2)} {
		if _, _, _, err := store.MarkingSourceFile(ctx, key); err == nil || left() != 0 {
			t.Errorf("%s: %v, файлов %d", name, err, left())
		}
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
