package httpapi

import (
	"errors"
	"log"
	"net/http"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/gin-gonic/gin"
)

// photo отдаёт фото товара из R2. Ключ — хеш содержимого, фото по ключу не меняется: кэш на год.
func (s *Server) photo(c *gin.Context) {
	data, contentType, err := s.photos.Get(c.Request.Context(), c.Param("key"))
	if err != nil {
		if errors.Is(err, photostore.ErrNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Фото не найдено"}})
			return
		}
		log.Printf("photo %s: %v", c.Param("key"), err)
		internalError(c)
		return
	}
	c.Header("Cache-Control", "private, max-age=31536000, immutable")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, contentType, data)
}
