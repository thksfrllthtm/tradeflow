package httpapi

// Access middleware: session check, role checks and the owner filter for estimates.

import (
	"net/http"
	"slices"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/gin-gonic/gin"
)

func (s *Server) requireUser(c *gin.Context) {
	token, err := c.Cookie(s.config.SessionCookieName)
	if err != nil || token == "" {
		unauthorized(c)
		return
	}
	user, err := s.auth.UserForToken(c.Request.Context(), token)
	if err != nil {
		unauthorized(c)
		return
	}
	if user.Role == repository.RoleMarker && !markerAllowed(c.Request.Method, c.FullPath()) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен маркировщику", "code": "forbidden"}})
		return
	}
	c.Set(userContextKey, user)
	c.Next()
}

// markerPrefixes — белый список маркировщика: вход, «Маркировки», чат справки на главной (фото его вопросов — тоже)
// и группа «Коды ТН ВЭД» (номенклатура с антидемпингом и СУР, база решений, справочник товаров, ТРОИС). Любой
// другой (и новый) раздел закрыт. Права внутри — как у бухгалтера: админские действия закрывает requireAdmin,
// подбор по сметам — requireEstimates.
var markerPrefixes = []string{
	"/api/auth", "/api/marking", "/api/tnved-agent", "/api/photos",
	"/api/tnved-nomenclature", "/api/tnved-antidumping", "/api/risk-indicators", "/api/code-decisions",
	"/api/product-directory", "/api/trademarks",
}

// markerAllowed — открыт ли маршрут (c.FullPath()) маркировщику: префикс целиком или с «/» после него
// (/api/trademarks — да, /api/trademarksX — нет), плюс чтение «Справочника» в шапке (GET /api/hints).
func markerAllowed(method, path string) bool {
	if method == http.MethodGet && path == "/api/hints" {
		return true
	}
	return slices.ContainsFunc(markerPrefixes, func(prefix string) bool {
		return path == prefix || strings.HasPrefix(path, prefix+"/")
	})
}

// requireAdmin follows requireUser on routes only administrators may use:
// employee management and changes to the shared directories.
func (s *Server) requireAdmin(c *gin.Context) {
	if !currentUser(c).IsAdmin() {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Недостаточно прав: действие доступно только администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireTranslator follows requireUser on the «Переводчик» section: translators and administrators only.
func (s *Server) requireTranslator(c *gin.Context) {
	if role := currentUser(c).Role; role != repository.RoleAdmin && role != repository.RoleTranslator {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Переводчик» доступен переводчикам и администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireMarking follows requireUser on «Маркировки»: markers, moderators and administrators only.
func (s *Server) requireMarking(c *gin.Context) {
	if role := currentUser(c).Role; role != repository.RoleAdmin && role != repository.RoleMarker && role != repository.RoleModerator {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Маркировки» доступен маркировщикам, модераторам и администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireOwnMarkingFile follows requireMarking on /api/marking/files/:id: a marker works only with own files,
// someone else's file (or one without an uploader) answers 404 like a missing one; an administrator works with all.
func (s *Server) requireOwnMarkingFile(c *gin.Context) {
	if currentUser(c).IsAdmin() {
		c.Next()
		return
	}
	id, ok := nctID(c)
	if !ok {
		c.Abort()
		return
	}
	owner, err := s.marking.FileOwner(c.Request.Context(), id)
	if err == nil && owner != currentUser(c).ID {
		err = repository.ErrNotFound
	}
	if err != nil {
		markingError(c, err)
		c.Abort()
		return
	}
	c.Next()
}

// requireNCT follows requireUser on «Получение NTIN»: accountants and administrators only.
func (s *Server) requireNCT(c *gin.Context) {
	if role := currentUser(c).Role; role != repository.RoleAdmin && role != repository.RoleAccountant {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Получение NTIN» доступен бухгалтерам и администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireEstimates follows requireUser on estimates, price matching and agent runs for estimate rows:
// closed to translators, accountants and markers.
func (s *Server) requireEstimates(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleTranslator || role == repository.RoleAccountant || role == repository.RoleMarker {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен переводчику, бухгалтеру и маркировщику", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireCeramics follows requireUser on «Керамика»: closed to translators, accountants, brokers and markers.
func (s *Server) requireCeramics(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleTranslator || role == repository.RoleAccountant || role == repository.RoleBroker || role == repository.RoleMarker {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Керамика» недоступен переводчику, бухгалтеру, брокеру и маркировщику", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireExportCheck follows requireUser on the export declaration check: closed to accountants, brokers and markers.
func (s *Server) requireExportCheck(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleAccountant || role == repository.RoleBroker || role == repository.RoleMarker {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Сверка с экспортной декларацией недоступна бухгалтеру, брокеру и маркировщику", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireNotTranslator follows requireUser on the product directory and the decision base:
// a translator works only with documents.
func (s *Server) requireNotTranslator(c *gin.Context) {
	if currentUser(c).Role == repository.RoleTranslator {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен переводчику", "code": "forbidden"}})
		return
	}
	c.Next()
}

// estimateScope is the owner filter for estimates: an administrator works with
// every employee's estimates, everyone else only with their own.
func estimateScope(c *gin.Context) int64 {
	user := currentUser(c)
	if user.IsAdmin() {
		return repository.AllUsers
	}
	return user.ID
}
