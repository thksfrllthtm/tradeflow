package httpapi

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ai"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/antidumping"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/ceramics"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/decisions"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/directory"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/employees"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/gloves"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/nct"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photojobs"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/riskindicators"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/tnvedagent"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/trademarks"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/translator"
	"github.com/gin-gonic/gin"
)

const userContextKey = "authenticated_user"

type Server struct {
	config            config.Config
	auth              *auth.AuthService
	tnvedNomenclature *directory.TNVEDNomenclatureService
	kzRates           *directory.TNVEDKZRateService
	antiDumping       *antidumping.Service
	riskIndicators    *riskindicators.Service
	trademarks        *trademarks.Service
	productDirectory  *directory.ProductDirectoryService
	goods             *goods.GoodsService
	goodsEstimates    *goods.GoodsEstimateService
	gloves            *gloves.Service
	employees         *employees.EmployeeService
	pricing           *goods.PricingService
	ceramics          *ceramics.CeramicsService
	decisions         *decisions.CodeDecisionService
	agent             *tnvedagent.TNVEDAgentService
	translator        *translator.Service
	legalActs         *legalacts.Updater
	nct               *nct.Service
	marking           *marking.Service
	warehouse         *marking.Warehouse // «Склад маркировок» администратора; без БД (тесты) — nil
	photos            *photostore.Store
	actions           *repository.Repository
	authMu            sync.Mutex
	authRates         map[string]authRate
}

func NewServer(database *repository.Repository, cfg config.Config) *Server {
	decisions := decisions.NewCodeDecisionService(database)
	// Фото в R2: настройки проверены в config.Load, ошибка здесь — только неверный R2_ACCOUNT_ID.
	photos, err := photostore.New(photostore.Config{
		AccountID: cfg.R2AccountID, AccessKeyID: cfg.R2AccessKeyID, SecretAccessKey: cfg.R2SecretAccessKey, Bucket: cfg.R2Bucket,
	})
	if err != nil {
		log.Fatal(err)
	}
	decisions.SetPhotos(photos)
	server := &Server{
		photos:            photos,
		config:            cfg,
		auth:              auth.NewAuthService(database, cfg.SessionTTL),
		tnvedNomenclature: directory.NewTNVEDNomenclatureService(database),
		kzRates:           directory.NewTNVEDKZRateService(database),
		antiDumping:       antidumping.NewService(database),
		riskIndicators:    riskindicators.NewService(database),
		trademarks:        trademarks.NewService(database),
		productDirectory:  directory.NewProductDirectoryService(database),
		goods:             goods.NewGoodsService(database),
		goodsEstimates:    goods.NewGoodsEstimateService(database),
		employees:         employees.NewEmployeeService(database),
		pricing:           goods.NewPricingService(database, ai.NewDeepSeekClient(cfg.DeepSeekAPIKey, cfg.DeepSeekModel), ai.NewClaudePriceClient(cfg.PricingClaudeAPIKey, cfg.PricingClaudeModel)),
		ceramics: ceramics.NewCeramicsService(database, ceramics.NewCeramicsAIClient(ceramics.CeramicsAIConfig{
			APIKey: cfg.CeramicsAIAPIKey, BaseURL: cfg.CeramicsAIBaseURL, Model: cfg.CeramicsAIModel, Vision: cfg.CeramicsAIVision,
		})),
		decisions:  decisions,
		translator: translator.NewService(database, translator.NewClient(cfg.TranslatorAIAPIKey, cfg.TranslatorAIBaseURL, cfg.TranslatorAIModel)),
		agent:      newAgentService(database, decisions, cfg),
		actions:    database,
		legalActs:  legalacts.NewUpdater(database),
	}
	server.agent.SetTrademarks(server.trademarks)
	server.agent.SetPhotos(photos)
	server.goods.SetPhotoStore(photos)
	server.goodsEstimates.SetPhotoStore(photos)
	// Без ключа ИИ — именно nil-интерфейс: «Перчатки» работают без подсказок.
	var glovesModel gloves.Vision
	if server.agent.ModelConfigured() {
		glovesModel = glovesVision{server.agent}
	}
	server.gloves = gloves.NewService(database, glovesModel)
	// ОКТРУ выбирает основная модель агента ТН ВЭД (одним коротким запросом, вне дневного лимита агента).
	// Ключ НКТ у каждой компании свой: заявки партии подаются с ключом её компании.
	nctClients := map[string]*nct.Client{}
	for company, key := range cfg.NCTAPIKeys {
		nctClients[company] = nct.NewClient(key, cfg.NCTBaseURL, cfg.NCTRPS)
	}
	server.nct = nct.NewService(database, nctClients, cfg.NCTBaseURL, server.agent,
		time.Duration(max(cfg.NCTPollMinutes, 1))*time.Minute)
	// Маркировки спрашивают обе модели агента напрямую (слоты), вне ролей, дневного лимита и бюджета тени;
	// исходные Excel загруженных файлов — в том же R2, что и фото (под marking/…).
	server.marking = marking.NewService(database, database, photos, func(first bool, model string) marking.SlotModel {
		return server.agent.SlotModel(first, model)
	})
	// Свои значения списков маркировок действуют сразу после запуска, до первого запроса.
	if database != nil {
		server.marking.Notifications = database // без БД (тесты) — nil: уведомления выключены
		server.warehouse = marking.NewWarehouse(database)
		loadCtx, cancelLoad := context.WithTimeout(context.Background(), 10*time.Second)
		server.marking.LoadOptions(loadCtx)
		cancelLoad()
	}
	return server
}

// newAgentService — агент ТН ВЭД: модель рассуждений TNVED_AI_MODEL и, если задана, отдельная модель для
// фото TNVED_AI_VISION_MODEL (описание фото, поиск похожих). Модель рассуждений без зрения (DeepSeek) фото не
// получает; Claude (TNVED_AI_PROVIDER=anthropic) смотрит фото сам и получает ещё и описание.
func newAgentService(database *repository.Repository, decisions *decisions.CodeDecisionService, cfg config.Config) *tnvedagent.TNVEDAgentService {
	model := tnvedagent.NewAgentModelClient(tnvedagent.AgentModelConfig{
		Provider: cfg.TNVEDAIProvider, APIKey: cfg.TNVEDAIAPIKey, BaseURL: cfg.TNVEDAIBaseURL, Model: cfg.TNVEDAIModel, Effort: cfg.TNVEDAIEffort,
		Vision:     cfg.TNVEDAIVision && (cfg.TNVEDAIVisionModel == "" || cfg.TNVEDAIProvider == "anthropic"),
		PriceInput: cfg.TNVEDAIPriceInput, PriceCached: cfg.TNVEDAIPriceCached, PriceOutput: cfg.TNVEDAIPriceOutput,
	})
	var vision *tnvedagent.AgentModelClient
	if cfg.TNVEDAIVisionModel != "" {
		vision = tnvedagent.NewAgentModelClient(tnvedagent.AgentModelConfig{
			APIKey: cfg.TNVEDAIVisionAPIKey, BaseURL: cfg.TNVEDAIVisionBaseURL, Model: cfg.TNVEDAIVisionModel, Vision: cfg.TNVEDAIVision,
			PriceInput: cfg.TNVEDAIVisionPriceInput, PriceCached: cfg.TNVEDAIVisionPriceCached, PriceOutput: cfg.TNVEDAIVisionPriceOutput,
			EmbedModel: cfg.TNVEDAIEmbedModel,
		})
	}
	agent := tnvedagent.NewTNVEDAgentService(database, model, vision, decisions, tnvedagent.AgentSettings{
		DailyLimit: cfg.TNVEDAIDailyLimit, NamingRule: cfg.TNVEDAINamingRule, WebSearchKey: cfg.TavilyAPIKey,
	})
	// Пара моделей: основная и тень; администратор меняет их местами и выключает тень (models.go).
	pair := tnvedagent.ModelPair{
		First: model, MainEffort: cfg.TNVEDAIEffort, DocumentsEffort: cfg.TNVEDAIDocumentsEffort, ShadowEffort: cfg.TNVEDAIShadowEffort,
		Shadow: tnvedagent.ShadowSettings{BudgetUSD: cfg.TNVEDAIShadowBudgetUSD, DailyLimit: cfg.TNVEDAIShadowDailyLimit},
	}
	if cfg.TNVEDAIShadowModel != "" {
		pair.Second = tnvedagent.NewAgentModelClient(tnvedagent.AgentModelConfig{
			Provider: cfg.TNVEDAIShadowProvider, APIKey: cfg.TNVEDAIShadowAPIKey, BaseURL: cfg.TNVEDAIShadowBaseURL, Model: cfg.TNVEDAIShadowModel,
			Vision: cfg.TNVEDAIShadowVision, Effort: cfg.TNVEDAIShadowEffort,
			PriceInput: cfg.TNVEDAIShadowPriceInput, PriceCached: cfg.TNVEDAIShadowPriceCached, PriceOutput: cfg.TNVEDAIShadowPriceOutput,
		})
	}
	agent.SetModels(pair)
	agent.SetDocumentsSource(cfg.TNVEDDocumentsSource)
	// Выбор администратора на странице «Обновление данных» важнее переменных окружения.
	if database != nil {
		loadCtx, cancelLoad := context.WithTimeout(context.Background(), 10*time.Second)
		if err := agent.LoadDocumentsSource(loadCtx); err != nil {
			log.Printf("documents source: load setting failed, using TNVED_DOCUMENTS_SOURCE: %v", err)
		}
		if err := agent.LoadModelRoles(loadCtx); err != nil {
			log.Printf("agent models: load setting failed, using environment: %v", err)
		}
		cancelLoad()
	}
	agent.SetDocumentsCompare(cfg.TNVEDDocumentsCompareFull, cfg.TNVEDDocumentsCompareSample)
	// Поиск по смыслу в базе решений — той же моделью эмбеддингов, что у агента.
	decisions.SetEmbedder(agent.Embedder())
	return agent
}

// StartBackground запускает фоновые задачи: антидемпинговые меры из файла программы (если их ещё
// не загружали), миниатюры записей базы решений без неё, описания фото для поиска похожих и
// переводы документов, прерванные перезапуском, снятие зависшего «обрабатывается» с заказов маркировок; с R2 — перенос старых фото в R2 и сборку мусора в R2.
func (s *Server) StartBackground(ctx context.Context) {
	photojobs.Start(ctx, s.actions, s.photos)
	if err := s.antiDumping.SeedIfEmpty(ctx); err != nil {
		log.Printf("anti-dumping measures: initial load failed: %v", err)
	}
	s.CleanupUserActions(ctx)
	go s.decisions.FillMissingThumbs(ctx)
	s.agent.StartPhotoWorker(ctx)
	go s.agent.WarmGeneralActs(ctx)
	s.marking.StartParsingCleanup(ctx)
	if err := s.translator.ResumeInterrupted(ctx); err != nil {
		log.Printf("translator: resume interrupted translations: %v", err)
	}
	// НКТ: подбор ОКТРУ (и прерванный перезапуском) и опрос статусов заявок раз в NCT_POLL_MINUTES.
	s.nct.Start(ctx)
}

// RecoverInterrupted помечает ошибкой подборы ИИ, прерванные перезапуском сервера, и снимает «обрабатывается» с заказов
// маркировок, разбор которых он прервал. Ошибка одного шага не отменяет другой.
func (s *Server) RecoverInterrupted(ctx context.Context) error {
	return errors.Join(s.marking.RecoverInterrupted(ctx), s.agent.RecoverInterrupted(ctx))
}

func (s *Server) Router() *gin.Engine {
	router := gin.New()
	// Файлы больше 8 МБ из multipart-запросов gin сохраняет во временный файл, а не держит
	// в памяти: на бесплатном Render всего 512 МБ, а Excel со сметой бывает до 100 МБ.
	router.MaxMultipartMemory = 8 << 20
	// recordAction до Recovery: упавший запрос попадёт в журнал с кодом 500.
	router.Use(gin.Logger(), s.recordAction, gin.Recovery())
	router.GET("/api/health", func(c *gin.Context) { c.Status(http.StatusNoContent) })

	auth := router.Group("/api/auth")
	auth.POST("/login", s.login)
	auth.POST("/register", s.register)
	auth.POST("/logout", s.logout)
	auth.GET("/me", s.requireUser, s.me)

	employees := router.Group("/api/employees")
	employees.Use(s.requireUser, s.requireAdmin)
	employees.GET("", s.listEmployees)
	employees.POST("", s.createEmployee)
	employees.PATCH("/:id", s.updateEmployee)
	employees.DELETE("/:id", s.deleteEmployee)

	// Журнал действий сотрудников — только администратор.
	router.GET("/api/user-actions", s.requireUser, s.requireAdmin, s.listUserActions)
	// Результаты последних обновлений справочников — страница «Обновление данных».
	router.GET("/api/data-updates", s.requireUser, s.requireAdmin, s.listDataUpdates)
	// «Справочник» в шапке: подсказки читают все, правит администратор.
	router.GET("/api/hints", s.requireUser, s.getHints)
	router.PUT("/api/hints", s.requireUser, s.requireAdmin, s.saveHints)

	// Подсказки для подбора цен под бюджет в сметах товаров.
	pricing := router.Group("/api/estimates")
	pricing.Use(s.requireUser, s.requireEstimates)
	pricing.POST("/price-weights", s.suggestPriceWeights)
	pricing.POST("/price-check", s.checkPrices)
	pricing.POST("/price-history", s.priceHistory)
	router.GET("/api/pricing-ai", s.requireUser, s.requireAdmin, s.priceAI)
	router.PUT("/api/pricing-ai", s.requireUser, s.requireAdmin, s.changePriceAI)

	tnvedNomenclature := router.Group("/api/tnved-nomenclature")
	tnvedNomenclature.Use(s.requireUser)
	tnvedNomenclature.GET("", s.listTNVEDNomenclature)
	tnvedNomenclature.POST("/lookup", s.lookupTNVEDNomenclature)
	tnvedNomenclature.POST("/import", s.requireAdmin, s.importTNVEDNomenclature)

	// Антидемпинговые меры ЕАЭС (реестр ЕЭК): список — всем, обновление с сайта ЕЭК — администратор.
	antiDumping := router.Group("/api/tnved-antidumping")
	antiDumping.Use(s.requireUser)
	antiDumping.GET("", s.listAntiDumping)
	antiDumping.POST("/refresh", s.requireAdmin, s.refreshAntiDumping)

	// Стоимостные индикаторы риска КГД (профили риска): список — всем, загрузка и удаление — администратор.
	riskIndicators := router.Group("/api/risk-indicators")
	riskIndicators.Use(s.requireUser)
	riskIndicators.GET("", s.listRiskIndicators)
	riskIndicators.POST("/import", s.requireAdmin, s.importRiskIndicators)
	riskIndicators.DELETE("/:id", s.requireAdmin, s.deleteRiskIndicators)

	// Таможенный реестр ОИС (ТРОИС): список, логотипы и проверка наименований — всем; загрузка файла
	// реестра и подпись логотипа — администратор.
	trademarkRoutes := router.Group("/api/trademarks")
	trademarkRoutes.Use(s.requireUser)
	trademarkRoutes.GET("", s.listTrademarks)
	trademarkRoutes.GET("/logo", s.trademarkLogo)
	trademarkRoutes.POST("/check", s.checkTrademarks)
	trademarkRoutes.POST("/import", s.requireAdmin, s.importTrademarks)
	trademarkRoutes.PATCH("/logo-name", s.requireAdmin, s.setTrademarkLogoName)
	trademarkRoutes.GET("/source", s.requireAdmin, s.trademarkSource)

	// Калькулятор утильсбора (перечень № 689, Методика № 448) — справочник в коде, без БД.
	router.GET("/api/util-fee", s.requireUser, s.requireUtilFee, s.listUtilFee)
	router.POST("/api/util-fee", s.requireUser, s.requireUtilFee, s.calculateUtilFee)
	router.POST("/api/util-fee/rows", s.requireUser, s.requireUtilFee, s.calculateUtilFeeRows)
	router.GET("/api/util-fee/sources", s.requireUser, s.requireAdmin, s.utilFeeSources)

	kzRates := router.Group("/api/tnved-kz-rates")
	kzRates.Use(s.requireUser, s.requireAdmin)
	kzRates.POST("/excel", s.kzRatesExcel)
	kzRates.POST("/import-pdf", s.importKZRatesPDF)
	kzRates.POST("/import", s.importKZRatesExcel)

	productsDirectory := router.Group("/api/product-directory")
	productsDirectory.Use(s.requireUser, s.requireNotTranslator)
	productsDirectory.GET("", s.listProductDirectory)
	productsDirectory.GET("/export", s.requireAdmin, s.exportProductDirectory)
	productsDirectory.POST("/import", s.requireAdmin, s.importProductDirectory)
	productsDirectory.POST("", s.requireAdmin, s.createProductDirectory)
	productsDirectory.PATCH("/:id", s.requireAdmin, s.updateProductDirectory)
	productsDirectory.POST("/:id/archive", s.requireAdmin, s.archiveProductDirectory)
	productsDirectory.POST("/:id/restore", s.requireAdmin, s.restoreProductDirectory)
	productsDirectory.POST("/:id/copy", s.requireAdmin, s.copyProductDirectory)

	// Разбор Excel, расчёт растаможки и экспорт смет товаров. Разбор Excel нужен и без смет — инвойсу
	// в «Получении NTIN» и импорту базы решений, поэтому он открыт и бухгалтеру.
	goods := router.Group("/api/goods")
	goods.Use(s.requireUser)
	goods.POST("/parse-xlsx", s.requireNotTranslator, s.parseGoodsXlsx)
	goods.POST("/calculate", s.requireEstimates, s.calculateGoods)
	goods.POST("/export", s.requireEstimates, s.exportGoods)

	// Перчатки: разбор файлов поставщика, сверка с файлом вагона, справочник моделей и документы партии.
	gloveRoutes := router.Group("/api/gloves")
	gloveRoutes.Use(s.requireUser, s.requireEstimates)
	gloveRoutes.POST("/parse", s.parseGloves)
	gloveRoutes.POST("/check", s.checkGloves)
	gloveRoutes.POST("/models", s.saveGloveModels)
	gloveRoutes.POST("/documents", s.gloveDocuments)
	gloveRoutes.POST("/parse-wagon", s.parseGlovesWagon)
	// Сохранённые партии — сметы товаров с блоком gloves — и их исходные файлы.
	gloveRoutes.GET("/batches", s.listGloveBatches)
	gloveRoutes.GET("/batches/:id/files", s.listGloveFiles)
	gloveRoutes.PUT("/batches/:id/files", s.saveGloveFiles)
	gloveRoutes.GET("/batches/:id/files/:kind", s.downloadGloveFile)

	// Сверка инвойса с китайской экспортной декларацией (без сохранения): всем вошедшим, кроме бухгалтера.
	router.POST("/api/export-check", s.requireUser, s.requireExportCheck, s.exportCheck)

	// Сметы товаров: список, карточка и сохранённый черновик с результатом.
	goodsEstimates := router.Group("/api/goods-estimates")
	goodsEstimates.Use(s.requireUser, s.requireEstimates)
	goodsEstimates.GET("", s.listGoodsEstimates)
	goodsEstimates.POST("", s.createGoodsEstimate)
	goodsEstimates.GET("/:id", s.getGoodsEstimate)
	goodsEstimates.PATCH("/:id", s.updateGoodsEstimate)
	goodsEstimates.DELETE("/:id", s.deleteGoodsEstimate)
	goodsEstimates.PATCH("/:id/draft", s.saveGoodsEstimateDraft)

	// Официальный курс НБРК на дату (?date=ГГГГ-ММ-ДД, ?currency=USD|EUR).
	// Курсы на сегодня — без входа: их показывают страницы входа и регистрации.
	router.GET("/api/rates/today", s.getTodayRates)
	rates := router.Group("/api/rates")
	rates.Use(s.requireUser)
	rates.GET("/nbk", s.getNBKRate)

	// База решений «товар из инвойса → код ТН ВЭД»: проверка, правка и импорт — администратор.
	decisions := router.Group("/api/code-decisions")
	decisions.Use(s.requireUser, s.requireNotTranslator)
	decisions.GET("", s.listCodeDecisions)
	decisions.GET("/stats", s.codeDecisionStats)
	decisions.GET("/estimate/:id", s.estimateDecisionStatus)
	decisions.GET("/:id", s.getCodeDecision)
	decisions.POST("", s.createCodeDecision)
	decisions.POST("/import", s.requireAdmin, s.importCodeDecisions)
	decisions.PATCH("/:id", s.requireAdmin, s.updateCodeDecision)
	decisions.POST("/:id/verify", s.requireAdmin, s.verifyCodeDecision)
	decisions.POST("/:id/reject", s.requireAdmin, s.rejectCodeDecision)
	decisions.DELETE("/:id", s.requireAdmin, s.deleteCodeDecision)
	decisions.POST("/delete", s.requireAdmin, s.deleteCodeDecisions)

	// Фото товаров из R2 по ссылке /api/photos/<ключ> — любому вошедшему сотруднику: переводчику тоже, в справке
	// с главной фото его сессий — такие же ссылки.
	router.GET("/api/photos/:key", s.requireUser, s.photo)

	// ИИ-агент подбора кода ТН ВЭД для строки сметы. Переводчику и бухгалтеру — только справка с главной
	// (вопрос, ответ, документы, наименование): подбор по сметам и запись в базу решений закрыты.
	agent := router.Group("/api/tnved-agent")
	agent.Use(s.requireUser)
	agent.GET("/status", s.agentStatus)
	agent.GET("/usage", s.requireAdmin, s.agentUsage)
	agent.GET("/log", s.requireAdmin, s.agentLog)
	agent.GET("/log/:id", s.requireAdmin, s.agentLogEntry)
	agent.GET("/models", s.requireAdmin, s.agentModels)
	agent.PUT("/models", s.requireAdmin, s.changeAgentModels)
	// База документов: ответы «Документы для ввоза» по кодам, справки tnved.info и акты в кэше — только администратор.
	agent.GET("/documents-base", s.requireAdmin, s.documentsBase)
	agent.GET("/documents-base/codes/:code", s.requireAdmin, s.documentsBaseCode)
	agent.GET("/documents-base/sources", s.requireAdmin, s.documentsSources)
	agent.GET("/documents-base/source", s.requireAdmin, s.documentsSource)
	agent.PUT("/documents-base/source", s.requireAdmin, s.changeDocumentsSource)
	agent.GET("/documents-base/comparison", s.requireAdmin, s.documentsComparisons)
	agent.GET("/documents-base/comparison/:id", s.requireAdmin, s.documentsComparison)
	agent.POST("/documents-base/comparison/:id/review", s.requireAdmin, s.reviewComparisonDifference)

	// Локальная база актов: проверка обновлений, редакции на одобрение, предложенные коды (только администратор);
	// проверка по расписанию — по токену, без сессии.
	router.POST("/api/legal-acts/check/scheduled", s.scheduledLegalActsCheck)
	legalActs := router.Group("/api/legal-acts")
	legalActs.Use(s.requireUser, s.requireAdmin)
	legalActs.GET("", s.legalActsList)
	legalActs.GET("/revisions/:id/items", s.legalActRevisionItems)
	legalActs.GET("/revisions/:id/text", s.legalActRevisionText)
	legalActs.POST("/check", s.startLegalActsCheck)
	legalActs.GET("/checks", s.legalActsChecks)
	legalActs.GET("/revisions", s.legalActRevisions)
	legalActs.GET("/revisions/:id", s.legalActRevision)
	legalActs.POST("/revisions/:id/approve", s.approveLegalActRevision)
	legalActs.POST("/revisions/:id/reject", s.rejectLegalActRevision)
	legalActs.GET("/suggestions", s.legalActSuggestions)
	legalActs.POST("/suggestions", s.applyLegalActSuggestion)
	legalActs.POST("/amendments/resolve", s.resolveLegalActAmendment)
	agent.GET("/sessions", s.requireEstimates, s.listAgentSessions)
	agent.POST("/sessions", s.requireEstimates, s.startAgentSession)
	agent.GET("/sessions/:id", s.getAgentSession)
	agent.POST("/sessions/:id/begin", s.requireEstimates, s.beginAgentSession)
	agent.POST("/sessions/:id/messages", s.messageAgentSession)
	agent.POST("/sessions/:id/rerun", s.requireEstimates, s.rerunAgentSession)
	agent.POST("/sessions/:id/documents", s.documentsAgentSession)
	agent.GET("/documents/:code", s.savedCodeDocuments)
	// Отмена — и подбора по смете, и вопроса в чате на главной (бухгалтер чатом пользуется).
	agent.POST("/sessions/:id/cancel", s.requireNotTranslator, s.cancelAgentSession)
	agent.POST("/sessions/:id/apply", s.requireEstimates, s.applyAgentSession)
	agent.POST("/sessions/:id/name", s.applyAgentName)
	agent.GET("/reference", s.referenceHistory)
	agent.POST("/reference", s.askReference)
	// «/троис» с главной: вопрос в истории, проверка бренда по ТРОИС в фоне (без подбора кода).
	agent.POST("/reference/trademarks", s.askTrademarks)
	agent.DELETE("/reference/:id", s.deleteReference)
	// Поделиться вопросом чата на главной с коллегой: открыть может автор или администратор, получатель только читает.
	agent.GET("/share-users", s.agentShareUsers)
	agent.GET("/sessions/:id/shares", s.agentShares)
	agent.POST("/sessions/:id/shares", s.shareAgentSession)
	agent.DELETE("/sessions/:id/shares/:userId", s.unshareAgentSession)

	// Подбор наименования и цены керамики — отдельный модуль, не связан со сметами и растаможкой.
	ceramics := router.Group("/api/ceramics")
	ceramics.Use(s.requireUser, s.requireCeramics)
	ceramics.GET("/status", s.ceramicsStatus)
	ceramics.GET("/types", s.listCeramicsTypes)
	ceramics.GET("/products", s.listCeramicsProducts)
	ceramics.POST("/products", s.createCeramicsProduct)
	ceramics.PATCH("/products/:id", s.updateCeramicsProduct)
	ceramics.DELETE("/products/:id", s.requireAdmin, s.deleteCeramicsProduct)
	ceramics.POST("/products/import", s.requireAdmin, s.importCeramicsProducts)
	ceramics.POST("/lookup", s.lookupCeramicsMarks)
	ceramics.POST("/analyze", s.analyzeCeramics)
	ceramics.POST("/price", s.ceramicsPrice)

	// Перевод Word-документов: только переводчики и администратор; документы видят и правят все они.
	translatorDocs := router.Group("/api/translator")
	translatorDocs.Use(s.requireUser, s.requireTranslator)
	translatorDocs.GET("/documents", s.listTranslatorDocuments)
	translatorDocs.POST("/documents", s.uploadTranslatorDocument)
	translatorDocs.GET("/documents/:id", s.getTranslatorDocument)
	translatorDocs.DELETE("/documents/:id", s.deleteTranslatorDocument)
	translatorDocs.POST("/documents/:id/translate", s.translateTranslatorDocument)
	translatorDocs.GET("/documents/:id/export", s.exportTranslatorDocument)
	translatorDocs.PATCH("/segments/:id", s.editTranslatorSegment)
	translatorDocs.POST("/segments/:id/retranslate", s.retranslateTranslatorSegment)
	translatorDocs.GET("/segments/:id/history", s.translatorSegmentHistory)

	// Регистрация товаров в Национальном каталоге товаров по инвойсу (NTIN) — администратор и бухгалтер;
	// настройки и справочники меняет только администратор.
	nctRoutes := router.Group("/api/nct")
	nctRoutes.Use(s.requireUser, s.requireNCT)
	nctRoutes.GET("/status", s.nctStatus)
	nctRoutes.GET("/settings", s.nctSettings)
	nctRoutes.PUT("/settings", s.requireAdmin, s.saveNCTSettings)
	nctRoutes.POST("/dictionaries/import", s.requireAdmin, s.importNCTDictionaries)
	nctRoutes.POST("/dictionaries/refresh", s.requireAdmin, s.refreshNCTDictionaries)
	nctRoutes.GET("/oktru", s.searchNCTOKTRU)
	nctRoutes.GET("/units", s.listNCTUnits)
	nctRoutes.GET("/countries", s.listNCTCountries)
	nctRoutes.GET("/batches", s.listNCTBatches)
	nctRoutes.POST("/batches", s.createNCTBatch)
	nctRoutes.GET("/batches/:id", s.getNCTBatch)
	nctRoutes.DELETE("/batches/:id", s.deleteNCTBatch)
	nctRoutes.GET("/batches/:id/export", s.exportNCTBatch)
	nctRoutes.POST("/batches/:id/rows/set", s.setNCTRows)
	nctRoutes.POST("/send", s.sendNCTRows)
	nctRoutes.POST("/refresh", s.refreshNCTStatuses)
	nctRoutes.POST("/rows/confirm", s.confirmNCTRows)
	nctRoutes.PATCH("/rows/:id", s.updateNCTRow)
	nctRoutes.POST("/rows/:id/duplicate-decision", s.decideNCTDuplicate)
	nctRoutes.POST("/rows/:id/publish", s.publishNCTRow)
	nctRoutes.POST("/rows/:id/reset", s.resetNCTRow)
	nctRoutes.POST("/rows/:id/recreate", s.recreateNCTRow)
	nctRoutes.DELETE("/rows/:id/request", s.deleteNCTRequest)
	nctRoutes.POST("/rows/:id/cancel", s.cancelNCTRequest)

	// Маркировки обуви для m-ark.asia — администратор, импортер, модератор, клиент и поставщик (как клиент: коды после
	// открытия маркировок — скачать, нанести, отправить логистике; но без склада). Файлы — свои (чужой — 404), администратору — все; импортеру — и заказы на модерации и заказы других импортеров (правит — только закреплённые
	// за ним), и — только для чтения — заказы, коды которых он принял от логистики; клиент свой заказ на модерации только смотрит, кроме строк, которые импортёр открыл ему для правки (requireMarkingFile). Заказ, который сотрудник создал для клиента,
	// клиент видит после открытия маркировок и только смотрит, но коды ведёт он: наносит и отправляет логистике. Отправить на модерацию и отозвать (пока никто
	// не взял) — владелец, вернуть — импортер, который ведёт заказ, или администратор. Настройки ИИ (страница «Обновление данных») —
	// только администратор, правило маркировок — и импортер. Логистика только читает (GET, cargoMarkingRoutes в requireMarking) список заказов
	// со своими строками, заказ, фото и коды своих строк (requireMarkingFile: заказ без его строк — 404).
	markingRoutes := router.Group("/api/marking")
	markingRoutes.Use(s.requireUser, s.requireMarking)
	markingRoutes.GET("/files", s.listMarkingFiles)
	markingRoutes.POST("/files", s.createMarkingFile)
	// Клиент заказа выбирают все, кто создаёт заказы, кроме клиента (у него — он сам).
	markingRoutes.GET("/clients", requireRoles("Список клиентов клиенту недоступен", repository.RoleAdmin, repository.RoleImporter,
		repository.RoleModerator, repository.RoleSupplier), s.markingClients)
	// Возврат: роль — до доступа к файлу, чужой роли 403, а не 404 или 409.
	markingRoutes.POST("/files/:id/return", requireRoles("Вернуть заказ с модерации может импортер или администратор", repository.RoleImporter, repository.RoleAdmin),
		s.requireMarkingFile, s.returnMarkingFile)
	// Закрепление за импортером — без requireMarkingFile (взять свободный заказ — изменение, которое тот запретил бы), только
	// с проверкой, что заказ ему виден (requireMarkingVisible, иначе 404): кто и что может, проверяет сам условный UPDATE. Взять — импортер, снять — импортер, за которым закреплён, или
	// администратор, закрепить за импортером — администратор; пока файл обрабатывается, администратору — 409 (markingParsed в
	// обработчиках; импортёр такой заказ ещё не видит).
	markingRoutes.POST("/files/:id/take", requireRoles("Взять заказ в работу может только импортер", repository.RoleImporter),
		s.requireMarkingVisible, s.takeMarkingFile)
	// Отозвать заказ на правку — тоже без requireMarkingFile (клиенту на отправленный заказ он отвечает 409): право
	// проверяет сам условный UPDATE — только владелец, чужой заказ — 404, в том числе администратору (у него «вернуть»).
	markingRoutes.POST("/files/:id/withdraw", s.withdrawMarkingFile)
	markingRoutes.POST("/files/:id/release", requireRoles("Снять заказ с импортера может импортер или администратор", repository.RoleImporter, repository.RoleAdmin),
		s.requireMarkingVisible, s.releaseMarkingFile)
	markingRoutes.PUT("/files/:id/assignee", s.requireAdmin, s.assignMarkingFile)
	// «Коды нанесены» у строки — владелец кодов заказа (клиент или поставщик, создавший заказ; у заказа сотрудника — его
	// клиент), а за клиента без входа (нет настоящего email или заблокирован) — сотрудник: администратор или автор заказа
	// (импортёр, который чужой заказ только ведёт, — 403); импортёр в заказе, который создал сам, — за любого клиента. Логисту и остальным — 403. Без requireMarkingFile: он
	// отвечает владельцу на отправленный заказ 409, а отметка ставится как раз на нём; право на заказ и состояние строки
	// проверяет сервис (чужой заказ — 404, клиент войдёт сам — сотруднику 403).
	applyRoles := requireRoles("Отметить нанесение кодов может владелец заказа или сотрудник за клиента без входа", repository.RoleClient,
		repository.RoleSupplier, repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator)
	markingRoutes.POST("/files/:id/rows/:row/applied", applyRoles, s.setMarkingRowApplied)
	markingRoutes.POST("/files/:id/rows/applied", applyRoles, s.setMarkingRowsApplied)
	// Передачи заказа логистике (накладные его строк), только чтение, — администратору всегда, импортёру и модератору —
	// когда они действуют за клиента без входа (проверяет сервис). Общий список передач сотрудникам закрыт — shipmentRoutes
	// ниже.
	markingRoutes.GET("/files/:id/shipments", requireRoles("Передачи заказа доступны администратору и сотруднику за клиента без входа",
		repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator), s.markingFileShipments)
	markingFileRoutes := markingRoutes.Group("/files/:id", s.requireMarkingFile)
	markingFileRoutes.GET("", s.markingFile)
	markingFileRoutes.PUT("", s.saveMarkingFile)
	markingFileRoutes.DELETE("", s.deleteMarkingFile)
	markingFileRoutes.POST("/sheet", s.changeMarkingSheet)
	// Клиент созданного заказа — сотрудник с правом править этот заказ; клиенту и поставщику — нет.
	markingFileRoutes.PUT("/client", requireRoles("Менять клиента заказа может только сотрудник", repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator),
		s.setMarkingClient)
	markingFileRoutes.POST("/check", s.checkMarkingFile)
	// Оценка по фото — не клиенту (после доступа к файлу: его заказ на модерации отвечает 409, как на любую правку).
	markingFileRoutes.POST("/photo-kinds", requireRoles("Оценка по фото клиенту недоступна", repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator),
		s.markingPhotoKinds)
	// Наименования по фото и заполнение по правилу — тоже не клиенту, ограничения доступа — как у сохранения таблицы.
	markingFileRoutes.POST("/photo-names", requireRoles("Наименования клиенту недоступны", repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator),
		s.markingPhotoNames)
	markingFileRoutes.POST("/rules", requireRoles("Правило клиенту недоступно", repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator),
		s.applyMarkingRules)
	markingFileRoutes.POST("/submit", s.submitMarkingFile)
	markingFileRoutes.GET("/photos", s.markingFilePhotos)
	markingFileRoutes.GET("/photos/:row", s.markingFilePhoto)
	// Статусы строк и выдача кодов (этап 3) — импортер или администратор (после доступа к файлу, как правка заказа: чужой
	// заказ — 404, свой отправленный клиенту — 409, свой клиенту или модератору — 403). Сами коды строк — не всем, кто читает
	// заказ (requireMarkingCodes): импортёр — которые ведёт или получает по накладным, логист — пока их не принял импортёр,
	// клиент — только открытые ему: маркировки открываются сами, когда решение есть у каждой строки заказа.
	markingFileRoutes.PUT("/stages", requireRoles("Статусы строк ставит импортер или администратор", repository.RoleImporter, repository.RoleAdmin),
		s.setMarkingStages)
	// Правка строки с кодами или отклонённой в отправленном заказе: просит и отзывает просьбу владелец (что заказ его — проверяет сервис),
	// отвечает импортёр, который ведёт заказ, или администратор.
	askRoles := requireRoles("Просить об изменении строки и о новых строках может клиент или поставщик, создавший заказ", repository.RoleClient, repository.RoleSupplier)
	markingFileRoutes.POST("/rows/:row/edit-request", askRoles, s.askMarkingRowEdit)
	markingFileRoutes.DELETE("/rows/:row/edit-request", askRoles, s.cancelMarkingRowEdit)
	decideRoles := requireRoles("Отвечает на просьбу импортёр, который ведёт заказ, или администратор", repository.RoleImporter, repository.RoleAdmin)
	markingFileRoutes.POST("/rows/:row/edit-decision", decideRoles, s.decideMarkingRowEdit)
	markingFileRoutes.DELETE("/rows/:row/edit-decision", decideRoles, s.closeMarkingRowEdit)
	// Новая строка — сразу тому, кто может править заказ (владельцу — до отправки), в отправленном заказе — по просьбе
	// владельца. Фото — только к добавленной строке.
	markingFileRoutes.POST("/rows", s.addMarkingRow)
	markingFileRoutes.POST("/rows-request", askRoles, s.askMarkingRows)
	markingFileRoutes.DELETE("/rows-request", askRoles, s.cancelMarkingRows)
	markingFileRoutes.POST("/rows-decision", decideRoles, s.decideMarkingRows)
	markingFileRoutes.POST("/rows/:row/photo", s.setMarkingRowPhoto)
	markingFileRoutes.GET("/marks/:row", s.requireMarkingCodes, s.markingRowCodes)
	// Коды строки файлом Excel — тем же, кто читает коды строки (клиенту и поставщику — после открытия маркировок).
	markingFileRoutes.GET("/rows/:row/codes.xlsx", s.requireMarkingCodes, s.markingRowCodesXLSX)
	markingFileRoutes.GET("/codes.xlsx", s.requireMarkingCodes, s.markingRowsCodesXLSX) // ?rows=2,5,7 — коды нескольких строк одним файлом
	markingRoutes.GET("/ai", s.requireAdmin, s.markingAI)
	markingRoutes.PUT("/ai", s.requireAdmin, s.changeMarkingAI)
	// Правило маркировок — общее на все заказы: смотрят и меняют импортер и администратор.
	ruleRoles := requireRoles("Правило маркировок доступно импортеру и администратору", repository.RoleImporter, repository.RoleAdmin)
	markingRoutes.GET("/rules", ruleRoles, s.markingRules)
	markingRoutes.PUT("/rules", ruleRoles, s.changeMarkingRules)
	// Свои значения списков сайта (встроенные не меняются) — импортер и администратор.
	optionRoles := requireRoles("Менять списки значений может импортер или администратор", repository.RoleImporter, repository.RoleAdmin)
	markingRoutes.POST("/options", optionRoles, s.addMarkingOption)
	markingRoutes.PUT("/options", optionRoles, s.renameMarkingOption)
	markingRoutes.DELETE("/options", optionRoles, s.deleteMarkingOption)
	// Склад кодов клиента и передачи кодов логистике (своих заказов и созданных для него сотрудником) — отдельной группой без requireMarking: логист работает на экране
	// заказов (в «Маркировках» — только чтение своих строк, cargoMarkingRoutes), здесь ему открыты передачи (приёмка по
	// строкам, накладная) и отправка импортёру ниже (sectionPrefixes). Склад, список логистов и отправка — клиент (коды
	// своих заказов, открытых ему); принять и отклонить — логист (только адресованные ему передачи, чужая — 404); список
	// передач — клиенту свои, логисту адресованные. Чужой роли — 403. Передача по ключу запроса
	// (by-key) — клиенту своя: после обрыва связи страница узнаёт, создана ли отправка.
	// Склад — только клиенту; список логистов, отправка, передача по ключу и список передач — и поставщику (владелец
	// заказа, как клиент). Список логистов, отправка, досылка, отзыв, передача по ключу и накладная — ещё администратору,
	// импортёру и модератору: за клиента без входа, от его имени; право на заказ проверяет сервис (нет права — 403, чужой
	// заказ — 404). Склад и список передач сотрудникам закрыты.
	clientOnly := requireRoles("Склад кодов и отправка логистике доступны только клиенту", repository.RoleClient)
	senders := requireRoles("Отправка логистике доступна клиенту, поставщику и сотруднику за клиента без входа", repository.RoleClient,
		repository.RoleSupplier, repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator)
	cargoOnly := requireRoles("Принять или отклонить передачу может только логистика", repository.RoleCargo)
	s.registerWarehouseRoutes(router)
	shipmentRoutes := router.Group("/api/marking")
	shipmentRoutes.Use(s.requireUser)
	shipmentRoutes.GET("/stock", clientOnly, s.markingStock)
	shipmentRoutes.GET("/cargos", senders, s.markingCargos)
	shipmentRoutes.POST("/shipments", senders, s.createMarkingShipment) // direct — без логистики, себе в приёмку: только импортёр
	// Досылка и отзыв ждущих строк своей накладной, пока её ждут, — отправителю (чужая — 404).
	shipmentRoutes.POST("/shipments/:id/items", senders, s.addMarkingShipmentItems)
	shipmentRoutes.POST("/shipments/:id/recall", senders, s.recallMarkingShipmentRows)
	shipmentRoutes.GET("/shipments/by-key/:key", senders, s.markingShipmentByKey)
	shipmentRoutes.GET("/shipments", requireRoles("Передачи кодов доступны клиенту, поставщику и логистике", repository.RoleClient, repository.RoleSupplier,
		repository.RoleCargo),
		s.listMarkingShipments)
	shipmentRoutes.POST("/shipments/:id/accept", cargoOnly, s.acceptMarkingShipment)
	shipmentRoutes.POST("/shipments/:id/reject", cargoOnly, s.rejectMarkingShipment)
	// Ошибочную приёмку строки логист отменяет сам, пока её коды не ушли импортёру; коробки ждущих строк — отметить, что
	// не приехало.
	shipmentRoutes.POST("/shipments/:id/undo", cargoOnly, s.undoMarkingShipmentRows)
	shipmentRoutes.GET("/shipments/:id/boxes", cargoOnly, s.markingShipmentBoxes)
	shipmentRoutes.GET("/shipments/:id/waybill.xlsx", requireRoles("Накладная передачи доступна клиенту, поставщику, логистике и сотруднику за клиента без входа",
		repository.RoleClient, repository.RoleSupplier, repository.RoleCargo, repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator),
		s.markingShipmentWaybill)
	// Склад логиста и передачи кодов импортёру (миграция 000090): склад (коды принятых им строк передач клиентов — для
	// отправки импортёру с экрана заказа), список импортёров, отправка, возврат строк, которые импортёр ещё не решил, и
	// передача по ключу — логист; принять (с недостачей коробок), отклонить, отменить ошибочную приёмку (пока коды не в
	// обороте), строки с фото, коробки и список передач — импортёр (только адресованные ему, чужая — 404); список и строки с
	// фото отключённого импортёра — ещё администратору (?importer=<id>, actingImporter). Остальным (клиенту, модератору) —
	// 403; у списка импортёров роли свои — ниже.
	cargoSender := requireRoles("Отправка импортёру доступна только логистике", repository.RoleCargo)
	const importerOnlyMessage = "Принять, отклонить передачу логистики или отменить приёмку может только импортёр"
	importerOnly := requireRoles(importerOnlyMessage, repository.RoleImporter)
	importerBill := s.actingImporter(importerOnlyMessage)
	shipmentRoutes.GET("/cargo-stock", cargoSender, s.markingCargoStock)
	// Список импортёров — ещё и поставщику с клиентом: они выбирают импортёра, загружая заказ.
	shipmentRoutes.GET("/importers", requireRoles("Список импортёров доступен логистике, поставщику и клиенту", repository.RoleCargo, repository.RoleSupplier, repository.RoleClient),
		s.markingImporters)
	shipmentRoutes.POST("/importer-shipments", cargoSender, s.createMarkingImporterShipment)
	shipmentRoutes.POST("/importer-shipments/recall", cargoSender, s.recallMarkingImporterShipmentRows)
	shipmentRoutes.GET("/importer-shipments/by-key/:key", cargoSender, s.markingImporterShipmentByKey)
	shipmentRoutes.GET("/importer-shipments", s.actingImporter("Передачи кодов от логистики доступны только импортёру"), s.listMarkingImporterShipments)
	shipmentRoutes.GET("/importer-shipments/:id/boxes", importerOnly, s.markingImporterShipmentBoxes)
	shipmentRoutes.GET("/importer-shipments/:id/rows", importerBill, s.markingImporterShipmentRows)
	shipmentRoutes.GET("/importer-shipments/:id/photos/:file/:row", importerBill, s.markingImporterShipmentPhoto)
	shipmentRoutes.POST("/importer-shipments/:id/accept", importerOnly, s.acceptMarkingImporterShipment)
	shipmentRoutes.POST("/importer-shipments/:id/reject", importerOnly, s.rejectMarkingImporterShipment)
	shipmentRoutes.POST("/importer-shipments/:id/undo", importerOnly, s.undoMarkingImporterShipment)
	// Склад импортёра (миграция 000092): коды принятых им передач, ввод в оборот (имитация) и передача введённых
	// клиенту — по накладной от логиста (shipmentId) или из всех принятых, по ключу запроса — импортёру,
	// каждому свои, и администратору за отключённого импортёра (?importer=<id>, actingImporter). Остальным — 403 (карго
	// закрыт и sectionPrefixes).
	importerStock := s.actingImporter("Склад импортёра доступен только импортёру")
	shipmentRoutes.GET("/importer-stock", importerStock, s.markingImporterStock)
	shipmentRoutes.POST("/importer-stock/circulate", importerStock, s.createMarkingImporterOperation(repository.MarkingOperationCirculate))
	shipmentRoutes.GET("/importer-stock/circulate/by-key/:key", importerStock, s.markingImporterOperationByKey(repository.MarkingOperationCirculate))
	shipmentRoutes.POST("/importer-stock/hand-over", importerStock, s.createMarkingImporterOperation(repository.MarkingOperationHandover))
	shipmentRoutes.GET("/importer-stock/hand-over/by-key/:key", importerStock, s.markingImporterOperationByKey(repository.MarkingOperationHandover))
	// Накладные импортёра клиенту (миграция 000098, создаёт их hand-over): список — клиенту адресованные ему, импортёру
	// отправленные им; принять (с недостачей коробок), отклонить, отменить приёмку, строки с фото и коробки — клиент, отозвать ждущую
	// целиком — импортёр; чужая — 404. Список и отзыв — ещё администратору за отключённого импортёра (?importer=<id>,
	// actingImporter). Остальным (поставщику, модератору) — 403. Доступа к заказу накладная не даёт — только к своим строкам.
	recipientOnly := requireRoles("Принять или отклонить передачу импортёра может только клиент", repository.RoleClient)
	sentBills := s.actingImporter("Передачи кодов клиенту доступны только клиенту и импортёру")
	shipmentRoutes.GET("/client-shipments", func(c *gin.Context) {
		if currentUser(c).Role != repository.RoleClient { // клиенту — адресованные ему; чьи отправленные видят остальные — actingImporter
			sentBills(c)
		}
	}, s.listMarkingClientShipments)
	shipmentRoutes.GET("/client-shipments/:id/boxes", recipientOnly, s.markingClientShipmentBoxes)
	shipmentRoutes.GET("/client-shipments/:id/rows", recipientOnly, s.markingClientShipmentRows)
	shipmentRoutes.GET("/client-shipments/:id/photos/:file/:row", recipientOnly, s.markingClientShipmentPhoto)
	shipmentRoutes.POST("/client-shipments/:id/accept", recipientOnly, s.acceptMarkingClientShipment)
	shipmentRoutes.POST("/client-shipments/:id/reject", recipientOnly, s.rejectMarkingClientShipment)
	shipmentRoutes.POST("/client-shipments/:id/undo", recipientOnly, s.undoMarkingClientShipment)
	shipmentRoutes.POST("/client-shipments/:id/recall", s.actingImporter("Отозвать передачу клиенту может только импортёр"), s.recallMarkingClientShipment)
	// Уведомления (миграция 000108) — всем участникам маркировок, каждому только свои.
	notified := requireRoles("Уведомления доступны участникам маркировок", repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator,
		repository.RoleClient, repository.RoleSupplier, repository.RoleCargo)
	shipmentRoutes.GET("/notifications", notified, s.listMarkingNotifications)
	shipmentRoutes.POST("/notifications/read", notified, s.readMarkingNotifications)

	// Неизвестный адрес. С STATIC_DIR (Railway) сервер отдаёт и сайт: GET/HEAD не к /api — файл из папки сайта
	// или index.html (маршруты SPA). Без STATIC_DIR (локально сайт отдаёт Vite), для /api и других методов — JSON 404.
	router.NoRoute(func(c *gin.Context) {
		method := c.Request.Method
		if s.config.StaticDir != "" && (method == http.MethodGet || method == http.MethodHead) &&
			!strings.HasPrefix(c.Request.URL.Path, "/api") && serveStatic(c, s.config.StaticDir) {
			return
		}
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Не найдено", "code": "not_found"}})
	})
	return router
}

// serveStatic отдаёт файл сайта из dir, а если его нет — index.html. http.Dir не выпускает за пределы dir
// («..» отрезается). Хешированные файлы Vite (/assets/*) кешируются навсегда, index.html — проверяется
// при каждом заходе, чтобы после выкладки браузер получил новые ссылки на assets. false — нет и index.html.
func serveStatic(c *gin.Context, dir string) bool {
	root := http.Dir(dir)
	name := path.Clean("/" + c.Request.URL.Path)
	file, info := openStaticFile(root, name)
	if file == nil {
		if strings.HasPrefix(name, "/assets/") { // файл старой сборки: 404, а не index.html вместо скрипта
			return false
		}
		name = "/index.html"
		if file, info = openStaticFile(root, name); file == nil {
			return false
		}
	}
	defer file.Close()
	switch {
	case name == "/index.html":
		c.Header("Cache-Control", "no-cache")
	case strings.HasPrefix(name, "/assets/"):
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), file)
	return true
}

// openStaticFile открывает обычный файл; папка или отсутствующий файл — nil.
func openStaticFile(root http.Dir, name string) (http.File, os.FileInfo) {
	file, err := root.Open(name)
	if err != nil {
		return nil, nil
	}
	info, err := file.Stat()
	if err != nil || info.IsDir() {
		file.Close()
		return nil, nil
	}
	return file, info
}
