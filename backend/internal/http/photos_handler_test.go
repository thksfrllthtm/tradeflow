package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/gin-gonic/gin"
)

// Фото по ссылке: сотруднику (и переводчику — фото справки) — байты с типом и кэшем на год, неизвестный ключ и
// выключенное хранилище — 404.
func TestPhotoServesStoredPhoto(t *testing.T) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	get := func(role, path string) *httptest.ResponseRecorder {
		router := gin.New()
		signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 7, Role: role}) }
		router.GET("/api/photos/:key", signedIn, server.photo)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		return response
	}

	if response := get(repository.RoleInvoicer, "/api/photos/"+"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png"); response.Code != http.StatusNotFound {
		t.Fatalf("выключенное хранилище: %d", response.Code)
	}

	server.photos = photostore.NewMemory()
	ref, err := server.photos.Put(context.Background(), "data:image/png;base64,iVBORw0KGgo=")
	if err != nil {
		t.Fatal(err)
	}
	response := get(repository.RoleInvoicer, ref)
	if response.Code != http.StatusOK || response.Body.String() != "\x89PNG\r\n\x1a\n" {
		t.Fatalf("инвойсер: %d %q", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Type"); got != "image/png" {
		t.Fatalf("Content-Type: %q", got)
	}
	if got := response.Header().Get("Cache-Control"); got != "private, max-age=31536000, immutable" {
		t.Fatalf("Cache-Control: %q", got)
	}
	if code := get(repository.RoleTranslator, ref).Code; code != http.StatusOK {
		t.Fatalf("переводчик: %d", code)
	}
	if code := get(repository.RoleInvoicer, "/api/photos/missing.png").Code; code != http.StatusNotFound {
		t.Fatalf("неизвестный ключ: %d", code)
	}
}
