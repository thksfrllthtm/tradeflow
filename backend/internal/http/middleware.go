package httpapi

// Access middleware: session check, role checks and the owner filter for estimates.

import (
	"net/http"
	"slices"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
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
	if !sectionAllowed(user.Role, c.Request.Method, c.FullPath()) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен", "code": "forbidden"}})
		return
	}
	c.Set(userContextKey, user)
	c.Next()
}

// sectionPrefixes — белые списки ролей с ограниченным доступом; любой другой (и новый) раздел им закрыт.
// Импортер: вход, «Маркировки», чат справки на главной (фото его вопросов — тоже) и группа «Коды ТН ВЭД» (номенклатура
// с антидемпингом и СУР, база решений, справочник товаров, ТРОИС); права внутри — как у бухгалтера: админские
// действия закрывает requireAdmin, подбор по сметам — requireEstimates. Клиент: только вход и «Маркировки». Карго: только
// вход, передачи кодов от клиентов, свой склад и передачи импортёру (ни файлов «Маркировок», ни склада клиента).
var sectionPrefixes = map[string][]string{
	repository.RoleImporter: {
		"/api/auth", "/api/marking", "/api/tnved-agent", "/api/photos",
		"/api/tnved-nomenclature", "/api/tnved-antidumping", "/api/risk-indicators", "/api/code-decisions",
		"/api/product-directory", "/api/trademarks",
	},
	repository.RoleClient: {"/api/auth", "/api/marking"},
	repository.RoleCargo: {"/api/auth", "/api/marking/shipments", "/api/marking/cargo-stock", "/api/marking/importers",
		"/api/marking/importer-shipments"},
}

// sectionAllowed — открыт ли маршрут (c.FullPath()) роли: роль без белого списка — да; иначе префикс целиком или с «/»
// после него (/api/trademarks — да, /api/trademarksX — нет), импортеру ещё чтение «Справочника» в шапке (GET /api/hints).
func sectionAllowed(role, method, path string) bool {
	prefixes, limited := sectionPrefixes[role]
	if !limited || role == repository.RoleImporter && method == http.MethodGet && path == "/api/hints" {
		return true
	}
	return slices.ContainsFunc(prefixes, func(prefix string) bool {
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

// requireMarking follows requireUser on «Маркировки»: importers, clients, moderators and administrators only.
func (s *Server) requireMarking(c *gin.Context) {
	if role := currentUser(c).Role; role != repository.RoleAdmin && role != repository.RoleImporter && role != repository.RoleModerator && role != repository.RoleClient {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Маркировки» доступен импортерам, клиентам, модераторам и администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireMarkingFile follows requireMarking on /api/marking/files/:id. An administrator works with every file, the
// uploader (any role) with own files, sent for moderation or not — except a client: on an own order sent for moderation
// the client only reads (GET), any change answers 409. An importer works with another user's order only while it is
// assigned to him and sent for moderation, but neither deletes it nor changes its sheet (403); assigned but returned
// to the client — reads only (changes 409). Another importer's own order and any order sent for moderation the importer
// only reads: changes answer 403 (taken by another importer, or free — take it first). Any other file (or one without
// an uploader) answers 404 like a missing one.
func (s *Server) requireMarkingFile(c *gin.Context) {
	user := currentUser(c)
	if user.IsAdmin() {
		c.Next()
		return
	}
	id, ok := nctID(c)
	if !ok {
		c.Abort()
		return
	}
	access, err := s.marking.FileAccess(c.Request.Context(), id)
	read := c.Request.Method == http.MethodGet
	switch {
	case err != nil:
	case access.Owner == user.ID:
		if user.Role == repository.RoleClient && access.Sent && !read {
			err = &marking.ConflictError{Message: "Заказ на модерации: изменения недоступны"}
		}
	case user.Role != repository.RoleImporter:
		err = repository.ErrNotFound
	case access.Assignee != nil && *access.Assignee == user.ID:
		if !access.Sent && !read {
			err = &marking.ConflictError{Message: "Заказ на доработке у клиента"}
		} else if path := c.FullPath(); c.Request.Method == http.MethodDelete && path == "/api/marking/files/:id" || path == "/api/marking/files/:id/sheet" {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Удалить заказ или сменить его лист может только владелец", "code": "forbidden"}})
			return
		}
	case access.OwnerRole == repository.RoleImporter || access.Sent:
		if !read {
			message := "Заказ ведёт другой импортер: только просмотр"
			if access.OwnerRole != repository.RoleImporter && access.Assignee == nil {
				message = "Сначала возьмите заказ в работу"
			}
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": message, "code": "forbidden"}})
			return
		}
	default:
		err = repository.ErrNotFound
	}
	if err != nil {
		markingError(c, err)
		c.Abort()
		return
	}
	c.Next()
}

// requireRoles follows requireMarking (or requireUser) on a route open only to these roles; anyone else gets 403 with message.
func requireRoles(message string, roles ...string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !slices.Contains(roles, currentUser(c).Role) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": message, "code": "forbidden"}})
			return
		}
		c.Next()
	}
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
// closed to translators, accountants and importers.
func (s *Server) requireEstimates(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleTranslator || role == repository.RoleAccountant || role == repository.RoleImporter {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен переводчику, бухгалтеру и импортеру", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireCeramics follows requireUser on «Керамика»: closed to translators, accountants, brokers and importers.
func (s *Server) requireCeramics(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleTranslator || role == repository.RoleAccountant || role == repository.RoleBroker || role == repository.RoleImporter {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Керамика» недоступен переводчику, бухгалтеру, брокеру и импортеру", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireExportCheck follows requireUser on the export declaration check: closed to accountants, brokers and importers.
func (s *Server) requireExportCheck(c *gin.Context) {
	if role := currentUser(c).Role; role == repository.RoleAccountant || role == repository.RoleBroker || role == repository.RoleImporter {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Сверка с экспортной декларацией недоступна бухгалтеру, брокеру и импортеру", "code": "forbidden"}})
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
