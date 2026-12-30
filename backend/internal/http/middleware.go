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
	if !sectionAllowed(user, c.Request.Method, c.FullPath()) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел недоступен", "code": "forbidden"}})
		return
	}
	c.Set(userContextKey, user)
	// Кто действует — в контекст запроса: уведомления маркировок не пишутся тому, кто сам совершил действие. Запрос остаётся
	// тем же (меняется на месте, а не подменяется копией): net/http удаляет временные файлы загрузок только у запроса,
	// который сам передал обработчику, — форма, разобранная в копии, оставила бы их на диске.
	*c.Request = *c.Request.WithContext(marking.WithActor(c.Request.Context(), user.ID))
	c.Next()
}

// sectionPrefixes — белые списки ролей с ограниченным доступом; любой другой (и новый) раздел им закрыт.
// Импортер: вход, «Маркировки», чат справки на главной (фото его вопросов — тоже) и группа «Коды ТН ВЭД» (номенклатура
// с антидемпингом и СУР, база решений, справочник товаров, ТРОИС); права внутри — как у бухгалтера: админские
// действия закрывает requireAdmin, подбор по сметам — requireEstimates; разделы, открытые импортёру администратором,
// добавляют свои префиксы (sectionRoutes). Клиент: только вход и «Маркировки» (список импортёров — выбрать импортёра
// заказа — открыт и ему). Логист (карго): вход, экран заказов
// «Маркировок» (только чтение своих строк: cargoMarkingRoutes в requireMarking), передачи от клиентов (приёмка по
// строкам, накладная) и отправка импортёру с экрана заказа (склад логиста cargo-stock, список импортёров, отправка и
// передача по ключу; список передач импортёру — только импортёру; склада клиента нет) и свои уведомления. Поставщик: вход и «Маркировки»
// (свои заказы как у клиента до модерации; склад, передачи и коды закрывают requireRoles; список импортёров — выбрать
// импортёра заказа — открыт). Клиенту, карго и поставщику
// записи администратора белые списки не расширяют.
var sectionPrefixes = map[string][]string{
	repository.RoleImporter: {
		"/api/auth", "/api/marking", "/api/tnved-agent", "/api/photos",
		"/api/tnved-nomenclature", "/api/tnved-antidumping", "/api/risk-indicators", "/api/code-decisions",
		"/api/product-directory", "/api/trademarks",
	},
	repository.RoleClient: {"/api/auth", "/api/marking"},
	repository.RoleCargo: {"/api/auth", "/api/marking/shipments", "/api/marking/cargo-stock", "/api/marking/importers",
		"/api/marking/importer-shipments", "/api/marking/files", "/api/marking/notifications"},
	repository.RoleSupplier: {"/api/auth", "/api/marking"},
}

// sectionRoutes — префиксы маршрутов раздела, которые добавляются импортёру, если раздел ему открыт (User.Can); права
// внутри по-прежнему проверяют requireEstimates и другие (/api/goods — разбор Excel и расчёт смет).
var sectionRoutes = map[string][]string{
	repository.SectionEstimates:   {"/api/goods", "/api/goods-estimates", "/api/estimates", "/api/rates", "/api/gloves"},
	repository.SectionUtilFee:     {"/api/util-fee"},
	repository.SectionCeramics:    {"/api/ceramics", "/api/goods"},
	repository.SectionExportCheck: {"/api/export-check"},
	repository.SectionTranslator:  {"/api/translator"},
	repository.SectionNCT:         {"/api/nct", "/api/goods"},
}

// sectionAllowed — открыт ли маршрут (c.FullPath()) сотруднику: роль без белого списка — да; иначе префикс целиком или
// с «/» после него (/api/trademarks — да, /api/trademarksX — нет), импортеру ещё чтение «Справочника» в шапке
// (GET /api/hints) и префиксы открытых ему разделов.
func sectionAllowed(user repository.User, method, path string) bool {
	prefixes, limited := sectionPrefixes[user.Role]
	if !limited || user.Role == repository.RoleImporter && method == http.MethodGet && path == "/api/hints" {
		return true
	}
	if user.Role == repository.RoleImporter {
		for _, section := range repository.Sections {
			if user.Can(section) {
				prefixes = slices.Concat(prefixes, sectionRoutes[section])
			}
		}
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

// requireSection — раздел открыт сотруднику (User.Can: роль и записи администратора поверх неё), иначе 403.
func requireSection(c *gin.Context, section, name string) {
	if !currentUser(c).Can(section) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «" + name + "» недоступен", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireTranslator follows requireUser on the «Переводчик» section: by role translators and administrators.
func (s *Server) requireTranslator(c *gin.Context) {
	requireSection(c, repository.SectionTranslator, "Переводчик")
}

// cargoMarkingRoutes — маршруты «Маркировок» (c.FullPath()), открытые логистике, только GET: список заказов с его
// строками, заказ, фото и коды его строк (что строки его, проверяют requireMarkingFile, обработчики и сервис). Любой другой
// (и новый) маршрут ему закрыт.
var cargoMarkingRoutes = []string{
	"/api/marking/files", "/api/marking/files/:id", "/api/marking/files/:id/photos", "/api/marking/files/:id/photos/:row",
	"/api/marking/files/:id/marks/:row", "/api/marking/files/:id/rows/:row/codes.xlsx", "/api/marking/files/:id/codes.xlsx",
}

// requireMarking follows requireUser on «Маркировки»: importers, clients, suppliers, moderators and administrators; cargo
// only reads (GET) cargoMarkingRoutes, anything else answers 403.
func (s *Server) requireMarking(c *gin.Context) {
	if currentUser(c).Role == repository.RoleCargo {
		if c.Request.Method != http.MethodGet || !slices.Contains(cargoMarkingRoutes, c.FullPath()) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Логистика только просматривает свои строки заказов", "code": "forbidden"}})
			return
		}
		c.Next()
		return
	}
	if role := currentUser(c).Role; role != repository.RoleAdmin && role != repository.RoleImporter && role != repository.RoleModerator &&
		!repository.OrderAuthorRole(role) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Раздел «Маркировки» доступен импортерам, клиентам, поставщикам, модераторам и администратору", "code": "forbidden"}})
		return
	}
	c.Next()
}

// requireMarkingFile follows requireMarking on /api/marking/files/:id. An administrator works with every file, the
// uploader (any role) with own files, sent for moderation or not — except a client or a supplier
// (repository.OrderAuthorRole): on an own order sent for moderation they only read (GET), any change answers 409, save for
// asking to edit a row or to add rows and, while the importer has opened a row for editing, saving, checking and submitting
// (markingSentChange; the service lets only the opened rows through). An
// importer works with another user's order only while it is assigned to him and sent for moderation, but neither
// deletes it nor changes its sheet (403); assigned but returned to the client — reads only (changes 409); assigned but never
// sent (a supplier or a client chose him on upload) — not visible yet, 404. Another importer's own order and any order sent for moderation the importer
// only reads: changes answer 403 (taken by another importer, or free — take it first); so does any other order whose codes the
// importer accepted from cargo (marking.Service.ImporterHolds). The codes themselves are narrower than the order:
// requireMarkingCodes. Any other file (or one without
// an uploader) answers 404 like a missing one. The client of an order uploaded by staff who holds its codes
// (repository.MarkingAccess.Holder: marks are opened to him or his codes are already shipped) only reads it: any change
// answers 409; before that — 404. Cargo (reads only — requireMarking) sees an order only with own rows
// (marking.Service.CargoRows): they go to the context (markingCargoRows) for the handlers; none — 404. While the file is
// still being parsed in the background any change that passed these checks answers 409 to everyone, administrators too;
// only the deletion is allowed (markingParsed).
func (s *Server) requireMarkingFile(c *gin.Context) {
	s.markingFileAccess(c, c.Request.Method == http.MethodGet)
}

// requireMarkingVisible — requireMarkingFile on a change that decides itself who may make it (taking an order, releasing it):
// only whether the user sees the order at all, 404 when he does not.
func (s *Server) requireMarkingVisible(c *gin.Context) { s.markingFileAccess(c, true) }

// markingFileAccess — requireMarkingFile; read — check the access as for reading.
func (s *Server) markingFileAccess(c *gin.Context, read bool) {
	user := currentUser(c)
	id, ok := nctID(c)
	if !ok {
		c.Abort()
		return
	}
	if user.IsAdmin() {
		if read || s.markingParsed(c, id) {
			c.Next()
		}
		return
	}
	if user.Role == repository.RoleCargo {
		rows, err := s.marking.CargoRows(c.Request.Context(), user.ID, id)
		if err == nil && len(rows) == 0 {
			err = repository.ErrNotFound
		}
		if err != nil {
			markingError(c, err)
			c.Abort()
			return
		}
		c.Set(markingCargoRowsKey, rows)
		c.Next()
		return
	}
	access, err := s.marking.FileAccess(c.Request.Context(), id)
	switch {
	case err != nil:
	case access.Owner == user.ID:
		if repository.OrderAuthorRole(user.Role) && access.Sent && !read && !markingSentChange(c, access.EditOpen) {
			message := "Заказ на модерации: изменения недоступны"
			if access.MarksOpened {
				message = "Маркировки уже выданы: изменения недоступны"
			}
			err = &marking.ConflictError{Message: message}
		}
	case access.Holder != nil && *access.Holder == user.ID:
		if !read {
			err = &marking.ConflictError{Message: "Заказ ведёт сотрудник: изменения недоступны"}
		}
	case user.Role != repository.RoleImporter:
		err = repository.ErrNotFound
	case leadsMarking(access, user.ID):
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
				message = markingTakeFirst
			}
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": message, "code": "forbidden"}})
			return
		}
	default: // импортёр: заказ не на модерации — только если он принял его коды от логистики
		var holds bool
		if holds, err = s.marking.ImporterHolds(c.Request.Context(), user.ID, id); err == nil && !holds {
			err = repository.ErrNotFound
		}
		if holds && !read {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "Заказ ведёт другой сотрудник: только просмотр", "code": "forbidden"}})
			return
		}
	}
	if err != nil {
		markingError(c, err)
		c.Abort()
		return
	}
	if read || s.markingParsed(c, id) {
		c.Next()
	}
}

// markingTakeFirst — an importer needs a free order to be his first.
const markingTakeFirst = "Сначала возьмите заказ в работу"

// leadsMarking reports whether the importer userID works with the order: uploaded it himself or has it assigned, once it was
// sent for moderation.
func leadsMarking(access repository.MarkingAccess, userID int64) bool {
	return access.Owner == userID || access.Assignee != nil && *access.Assignee == userID && (access.Sent || access.Returned)
}

// requireMarkingCodes follows requireMarkingFile on the routes that return the codes themselves: seeing an order is not enough.
// The importer who works with the order (leadsMarking) reads all its codes; any other importer only the codes of the bills cargo
// sent him, waiting or accepted (marking.Service.ImporterHasCodes), and with none of them — 403. Cargo reads own codes until the
// importer accepts them. For both the user goes to the context (markingHolderKey): the service leaves only his codes and
// answers 404 to a row without them. Everyone else — as requireMarkingFile and the handlers decide.
func (s *Server) requireMarkingCodes(c *gin.Context) {
	user := currentUser(c)
	if user.Role != repository.RoleImporter && user.Role != repository.RoleCargo {
		c.Next()
		return
	}
	id, ok := nctID(c)
	if !ok {
		c.Abort()
		return
	}
	if user.Role == repository.RoleImporter {
		access, err := s.marking.FileAccess(c.Request.Context(), id)
		has := false
		if err == nil {
			if leadsMarking(access, user.ID) {
				c.Next()
				return
			}
			has, err = s.marking.ImporterHasCodes(c.Request.Context(), user.ID, id)
		}
		if err == nil && !has {
			message := "Коды заказа видит только импортёр, который его ведёт"
			if access.OwnerRole != repository.RoleImporter && access.Assignee == nil {
				message = markingTakeFirst
			}
			err = &marking.ForbiddenError{Message: message}
		}
		if err != nil {
			markingError(c, err)
			c.Abort()
			return
		}
	}
	c.Set(markingHolderKey, user.ID)
	c.Next()
}

// markingSentChange reports whether a client or a supplier may send this change to an own order already sent for moderation:
// asking to edit a row or to add rows (and withdrawing it) always, working on the opened rows only while there are any.
func markingSentChange(c *gin.Context, editOpen bool) bool {
	switch c.Request.Method + " " + c.FullPath() {
	case "POST /api/marking/files/:id/rows/:row/edit-request", "DELETE /api/marking/files/:id/rows/:row/edit-request",
		"POST /api/marking/files/:id/rows-request", "DELETE /api/marking/files/:id/rows-request":
		return true
	case "PUT /api/marking/files/:id", "POST /api/marking/files/:id/check", "POST /api/marking/files/:id/submit",
		"POST /api/marking/files/:id/rows/:row/photo":
		return editOpen
	}
	return false
}

// markingParsed — заказ id можно менять: ИИ его в фоне уже не разбирает; чтение и удаление заказа — всегда. Иначе ответ 409
// (сбой БД — 500), и цепочка прервана.
func (s *Server) markingParsed(c *gin.Context, id int64) bool {
	method := c.Request.Method
	if method == http.MethodGet || method == http.MethodDelete && c.FullPath() == "/api/marking/files/:id" {
		return true
	}
	parsing, err := s.marking.Parsing(c.Request.Context(), id)
	if err == nil && parsing {
		err = &marking.ConflictError{Message: "Файл ещё обрабатывается: дождитесь окончания"}
	}
	if err != nil {
		markingError(c, err)
		c.Abort()
		return false
	}
	return true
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

// requireNCT follows requireUser on «Получение NTIN»: by role accountants and administrators.
func (s *Server) requireNCT(c *gin.Context) {
	requireSection(c, repository.SectionNCT, "Получение NTIN")
}

// requireEstimates follows requireUser on estimates, price matching and agent runs for estimate rows:
// by role closed to translators, accountants, importers, clients and cargo.
func (s *Server) requireEstimates(c *gin.Context) {
	requireSection(c, repository.SectionEstimates, "Сметы")
}

// requireUtilFee follows requireUser on «Утильсбор»: by role closed to importers, clients and cargo.
func (s *Server) requireUtilFee(c *gin.Context) {
	requireSection(c, repository.SectionUtilFee, "Утильсбор")
}

// requireCeramics follows requireUser on «Керамика»: by role closed to translators, accountants, brokers, importers,
// clients and cargo.
func (s *Server) requireCeramics(c *gin.Context) {
	requireSection(c, repository.SectionCeramics, "Керамика")
}

// requireExportCheck follows requireUser on the export declaration check: by role closed to accountants, brokers,
// importers, clients and cargo.
func (s *Server) requireExportCheck(c *gin.Context) {
	requireSection(c, repository.SectionExportCheck, "Сверка с экспортной декларацией")
}

// requireNotTranslator follows requireUser on the product directory and the decision base:
// a translator works only with documents — unless an administrator opened estimates to him (they need both).
func (s *Server) requireNotTranslator(c *gin.Context) {
	if user := currentUser(c); user.Role == repository.RoleTranslator && !user.Can(repository.SectionEstimates) {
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
