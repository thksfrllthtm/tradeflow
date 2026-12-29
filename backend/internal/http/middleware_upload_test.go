package httpapi

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

// Вошедший сотрудник загрузил файл больше 32 МБ: net/http складывает его во временный файл и удаляет после ответа — но только
// у того запроса, который сам передал обработчику. Подмени requireUser запрос копией (Request.WithContext), форма разобралась
// бы в копии, и файлы копились бы на диске сервера до перезапуска. Сервер настоящий: с ResponseRecorder удаления нет вовсе.
func TestRequireUserKeepsUploadCleanup(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
		t.Setenv(name, dir)
	}
	server, _ := markingServer(repository.RoleAdmin)
	router := gin.New()
	router.POST("/upload", server.requireUser, func(c *gin.Context) {
		file, _, err := c.Request.FormFile("file")
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		file.Close()
		if found, _ := filepath.Glob(filepath.Join(dir, "multipart-*")); len(found) != 1 {
			t.Errorf("файл должен лежать на диске, пока идёт запрос: %v", found)
		}
		c.Status(http.StatusNoContent)
	})
	listener := httptest.NewServer(router)
	defer listener.Close()

	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("file", "big.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(make([]byte, 33<<20)); err != nil {
		t.Fatal(err)
	}
	form.Close()
	request, err := http.NewRequest(http.MethodPost, listener.URL+"/upload", &body)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", form.FormDataContentType())
	request.AddCookie(&http.Cookie{Name: "test_session", Value: "token"})
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	listener.Close() // ждёт конца запроса: временные файлы удаляются уже после ответа
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("загрузка: %d, ждали 204", response.StatusCode)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "multipart-*")); len(left) != 0 {
		t.Errorf("временные файлы загрузки остались: %v", left)
	}
}
