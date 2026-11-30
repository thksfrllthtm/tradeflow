// Package photostore — фото товаров в Cloudflare R2 (S3-совместимое хранилище) вместо data URL в БД.
// В БД вместо data URL хранится ссылка /api/photos/<ключ>, ключ — sha256 байтов фото и расширение,
// поэтому одно фото, скопированное между таблицами, хранится один раз. Без настроек R2 хранилище
// выключено и data URL остаются в БД как есть.
package photostore

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// RefPrefix — начало ссылки на фото в хранилище; после него идёт ключ.
const RefPrefix = "/api/photos/"

// ErrNotFound — фото нет в хранилище, ключ некорректный или хранилище выключено.
var ErrNotFound = errors.New("photo not found")

// ErrInvalidDataURL — data URL JPEG или PNG с испорченным base64: повтор не поможет, в отличие от ошибки R2.
var ErrInvalidDataURL = errors.New("photo store: invalid data URL")

var keyPattern = regexp.MustCompile(`^[0-9a-f]{64}\.(jpg|png)$`)

// dataURLPrefixes — поддерживаемые data URL: префикс → расширение ключа.
var dataURLPrefixes = map[string]string{
	"data:image/jpeg;base64,": "jpg",
	"data:image/png;base64,":  "png",
}

var contentTypes = map[string]string{"jpg": "image/jpeg", "png": "image/png"}

// Исходные Excel раздела «Маркировки» лежат в том же бакете под ключом marking/<id файла>-<случайное>.<xlsx|xls>.
// Это не фото: keyPattern их не пропускает, поэтому /api/photos их не отдаёт, а сборка мусора фото не удаляет.
var (
	markingKeyPattern = regexp.MustCompile(`^marking/[0-9]+-[0-9a-f]{32}\.(xlsx|xls)$`)
	markingTypes      = map[string]string{
		".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		".xls":  "application/vnd.ms-excel",
	}
)

// Config — доступ к бакету R2: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
type Config struct {
	AccountID       string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
}

// Object — фото в хранилище: ключ и время последней записи.
type Object struct {
	Key          string
	LastModified time.Time
}

// backend — где лежат байты фото: R2 или память (тесты).
type backend interface {
	put(ctx context.Context, key string, body io.Reader, size int64, contentType string) error
	get(ctx context.Context, key string) ([]byte, error)
	download(ctx context.Context, key string, w io.Writer) (int64, error)
	list(ctx context.Context) ([]Object, error)
	remove(ctx context.Context, key string) error
}

// Store — хранилище фото. nil и выключенное хранилище безопасны: Put возвращает строку как есть, Get — ErrNotFound.
type Store struct {
	backend backend
}

// New — хранилище R2; без AccountID (R2 не настроен) — выключенное хранилище.
func New(cfg Config) (*Store, error) {
	if cfg.AccountID == "" {
		return &Store{}, nil
	}
	client, err := minio.New(cfg.AccountID+".r2.cloudflarestorage.com", &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKeyID, cfg.SecretAccessKey, ""),
		Secure: true,
		Region: "auto",
	})
	if err != nil {
		return nil, fmt.Errorf("photo store: %w", err)
	}
	return &Store{backend: &r2Backend{client: client, bucket: cfg.Bucket}}, nil
}

// NewMemory — включённое хранилище в памяти для тестов.
func NewMemory() *Store {
	return &Store{backend: &memoryBackend{objects: map[string]memoryObject{}}}
}

// NewFailing — включённое хранилище для тестов, которое на любую запись и чтение отвечает err (R2 недоступен).
func NewFailing(err error) *Store {
	return &Store{backend: failingBackend{err: err}}
}

// Enabled — хранилище настроено (R2 или память в тестах).
func (s *Store) Enabled() bool {
	return s != nil && s.backend != nil
}

// IsRef — строка является ссылкой на фото в хранилище.
func IsRef(s string) bool {
	key, ok := strings.CutPrefix(s, RefPrefix)
	return ok && keyPattern.MatchString(key)
}

// Put сохраняет фото из data URL (JPEG или PNG) и возвращает ссылку /api/photos/<ключ>. Ссылку и любую строку
// при выключенном хранилище возвращает как есть; другие строки — ошибка.
func (s *Store) Put(ctx context.Context, value string) (string, error) {
	if s == nil || s.backend == nil || IsRef(value) {
		return value, nil
	}
	for prefix, ext := range dataURLPrefixes {
		encoded, ok := strings.CutPrefix(value, prefix)
		if !ok {
			continue
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return "", fmt.Errorf("%w: %w", ErrInvalidDataURL, err)
		}
		sum := sha256.Sum256(data)
		key := hex.EncodeToString(sum[:]) + "." + ext
		if err := s.backend.put(ctx, key, bytes.NewReader(data), int64(len(data)), contentTypes[ext]); err != nil {
			return "", fmt.Errorf("photo store: put %s: %w", key, err)
		}
		return RefPrefix + key, nil
	}
	// WebP и GIF (редко: браузер не смог пересжать фото) остаются data URL в БД, как раньше.
	if strings.HasPrefix(value, "data:image/webp;base64,") || strings.HasPrefix(value, "data:image/gif;base64,") {
		return value, nil
	}
	return "", errors.New("photo store: not an image data URL")
}

// Get — байты фото и его Content-Type по ключу.
func (s *Store) Get(ctx context.Context, key string) ([]byte, string, error) {
	if s == nil || s.backend == nil || !keyPattern.MatchString(key) {
		return nil, "", ErrNotFound
	}
	data, err := s.backend.get(ctx, key)
	if err != nil {
		return nil, "", err
	}
	return data, contentTypes[key[strings.LastIndexByte(key, '.')+1:]], nil
}

// DataURL — фото как data URL (для ИИ, хеша и выгрузки в XLSX): data URL возвращает как есть, ссылку
// загружает из хранилища.
func (s *Store) DataURL(ctx context.Context, value string) (string, error) {
	if !IsRef(value) {
		return value, nil
	}
	data, contentType, err := s.Get(ctx, strings.TrimPrefix(value, RefPrefix))
	if err != nil {
		return "", err
	}
	return "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// List — все объекты хранилища (для сборки мусора); выключенное хранилище — пустой список.
func (s *Store) List(ctx context.Context) ([]Object, error) {
	if !s.Enabled() {
		return nil, nil
	}
	return s.backend.list(ctx)
}

// Delete удаляет фото по ключу; удалённое раньше — не ошибка.
func (s *Store) Delete(ctx context.Context, key string) error {
	if !s.Enabled() || !keyPattern.MatchString(key) {
		return ErrNotFound
	}
	return s.backend.remove(ctx, key)
}

// IsMarkingKey — ключ исходника маркировок (marking/…) в формате PutMarkingSource.
func IsMarkingKey(key string) bool {
	return markingKeyPattern.MatchString(key)
}

// PutMarkingSource сохраняет исходный Excel файла маркировок id (body длиной size байт пишется потоком) и возвращает
// его ключ: marking/<id>-<32 случайных hex>.<расширение fileName> — непредсказуемый. Выключенное хранилище — "" без
// ошибки; не .xlsx и не .xls — ошибка.
func (s *Store) PutMarkingSource(ctx context.Context, id int64, fileName string, body io.Reader, size int64) (string, error) {
	if !s.Enabled() {
		return "", nil
	}
	ext := strings.ToLower(path.Ext(fileName))
	contentType, ok := markingTypes[ext]
	if !ok {
		return "", fmt.Errorf("photo store: not an Excel file %q", fileName)
	}
	key := fmt.Sprintf("marking/%d-%s%s", id, hex.EncodeToString(randomBytes(16)), ext)
	if err := s.backend.put(ctx, key, body, size, contentType); err != nil {
		return "", fmt.Errorf("photo store: put %s: %w", key, err)
	}
	return key, nil
}

// MarkingSource — исходный Excel по ключу из PutMarkingSource; нет, ключ чужой или хранилище выключено — ErrNotFound.
func (s *Store) MarkingSource(ctx context.Context, key string) ([]byte, error) {
	if !s.Enabled() || !markingKeyPattern.MatchString(key) {
		return nil, ErrNotFound
	}
	return s.backend.get(ctx, key)
}

// MarkingSourceFile — исходный Excel по ключу, скачанный потоком во временный файл (os.TempDir), чтобы не держать
// весь файл в памяти. release закрывает и удаляет файл — вызывать обязательно, когда source больше не нужен. Ошибки —
// как у MarkingSource; при ошибке временного файла не остаётся.
func (s *Store) MarkingSourceFile(ctx context.Context, key string) (source io.ReaderAt, size int64, release func(), err error) {
	if !s.Enabled() || !markingKeyPattern.MatchString(key) {
		return nil, 0, nil, ErrNotFound
	}
	file, err := os.CreateTemp("", "marking-*"+path.Ext(key))
	if err != nil {
		return nil, 0, nil, fmt.Errorf("photo store: temp file: %w", err)
	}
	release = func() {
		_ = file.Close() // до удаления: на Windows открытый файл не удалить
		_ = os.Remove(file.Name())
	}
	if size, err = s.backend.download(ctx, key, file); err != nil {
		release()
		return nil, 0, nil, err
	}
	return file, size, release, nil
}

// DeleteMarkingSource удаляет исходный Excel; удалённый раньше — не ошибка.
func (s *Store) DeleteMarkingSource(ctx context.Context, key string) error {
	if !s.Enabled() || !markingKeyPattern.MatchString(key) {
		return ErrNotFound
	}
	return s.backend.remove(ctx, key)
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b) // crypto/rand.Read не возвращает ошибок
	return b
}

type r2Backend struct {
	client *minio.Client
	bucket string
}

func (b *r2Backend) put(ctx context.Context, key string, body io.Reader, size int64, contentType string) error {
	_, err := b.client.PutObject(ctx, b.bucket, key, body, size, minio.PutObjectOptions{ContentType: contentType})
	return err
}

func (b *r2Backend) get(ctx context.Context, key string) ([]byte, error) {
	object, err := b.client.GetObject(ctx, b.bucket, key, minio.GetObjectOptions{})
	if err == nil {
		defer object.Close()
		// Размер известен заранее: io.ReadAll держал бы куски и итоговую копию — вдвое больше файла (исходник
		// маркировок до 200 МБ).
		var info minio.ObjectInfo
		if info, err = object.Stat(); err == nil {
			data := make([]byte, info.Size)
			if _, err = io.ReadFull(object, data); err == nil {
				return data, nil
			}
		}
	}
	if minio.ToErrorResponse(err).Code == minio.NoSuchKey {
		return nil, ErrNotFound
	}
	return nil, fmt.Errorf("photo store: get %s: %w", key, err)
}

func (b *r2Backend) download(ctx context.Context, key string, w io.Writer) (int64, error) {
	object, err := b.client.GetObject(ctx, b.bucket, key, minio.GetObjectOptions{})
	if err == nil {
		defer object.Close()
		var n int64
		if n, err = io.Copy(w, object); err == nil {
			return n, nil
		}
	}
	if minio.ToErrorResponse(err).Code == minio.NoSuchKey {
		return 0, ErrNotFound
	}
	return 0, fmt.Errorf("photo store: get %s: %w", key, err)
}

func (b *r2Backend) list(ctx context.Context) ([]Object, error) {
	var objects []Object
	for object := range b.client.ListObjects(ctx, b.bucket, minio.ListObjectsOptions{Recursive: true}) {
		if object.Err != nil {
			return nil, fmt.Errorf("photo store: list: %w", object.Err)
		}
		objects = append(objects, Object{Key: object.Key, LastModified: object.LastModified})
	}
	return objects, nil
}

func (b *r2Backend) remove(ctx context.Context, key string) error {
	if err := b.client.RemoveObject(ctx, b.bucket, key, minio.RemoveObjectOptions{}); err != nil {
		return fmt.Errorf("photo store: delete %s: %w", key, err)
	}
	return nil
}

type memoryObject struct {
	data     []byte
	modified time.Time
}

type memoryBackend struct {
	mu      sync.Mutex
	objects map[string]memoryObject
}

func (b *memoryBackend) put(_ context.Context, key string, body io.Reader, _ int64, _ string) error {
	data, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.objects[key] = memoryObject{data: data, modified: time.Now()}
	return nil
}

func (b *memoryBackend) get(_ context.Context, key string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	object, ok := b.objects[key]
	if !ok {
		return nil, ErrNotFound
	}
	return bytes.Clone(object.data), nil
}

func (b *memoryBackend) download(_ context.Context, key string, w io.Writer) (int64, error) {
	b.mu.Lock()
	object, ok := b.objects[key]
	b.mu.Unlock()
	if !ok {
		return 0, ErrNotFound
	}
	n, err := w.Write(object.data) // data после put не меняется
	return int64(n), err
}

func (b *memoryBackend) list(context.Context) ([]Object, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	objects := make([]Object, 0, len(b.objects))
	for key, object := range b.objects {
		objects = append(objects, Object{Key: key, LastModified: object.modified})
	}
	return objects, nil
}

func (b *memoryBackend) remove(_ context.Context, key string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.objects, key)
	return nil
}

type failingBackend struct{ err error }

func (b failingBackend) put(context.Context, string, io.Reader, int64, string) error { return b.err }

func (b failingBackend) get(context.Context, string) ([]byte, error) { return nil, b.err }

func (b failingBackend) download(context.Context, string, io.Writer) (int64, error) { return 0, b.err }

func (b failingBackend) list(context.Context) ([]Object, error) { return nil, b.err }

func (b failingBackend) remove(context.Context, string) error { return b.err }
