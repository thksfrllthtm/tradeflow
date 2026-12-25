package config

import (
	"cmp"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/shopspring/decimal"
)

type Config struct {
	DatabaseURL       string
	Port              string
	SessionCookieName string
	SessionTTL        time.Duration
	CookieSecure      bool
	DeepSeekAPIKey    string
	DeepSeekModel     string
	// PricingClaude* — второй ИИ подбора цен «По товарам» (выбор — в «Обновлении данных»): ключ PRICING_CLAUDE_API_KEY
	// (по умолчанию ANTHROPIC_API_KEY, затем ключ агента или тени на Claude), модель PRICING_CLAUDE_MODEL (по умолчанию claude-opus-5-6).
	PricingClaudeAPIKey string
	PricingClaudeModel  string
	// Керамика: любой OpenAI-совместимый Chat Completions API (CERAMICS_AI_*). Не задана ни одна из трёх (ключ,
	// адрес, модель) — модель для фото TNVED_AI_VISION_MODEL с её ключом и адресом, без неё — DeepSeek.
	// CeramicsAIVision — отправлять модели фото товара.
	CeramicsAIAPIKey  string
	CeramicsAIBaseURL string
	CeramicsAIModel   string
	CeramicsAIVision  bool
	// ИИ-агент подбора кода ТН ВЭД: OpenAI-совместимый API с инструментами (по умолчанию
	// DeepSeek Flash). Цены — USD за 1 млн токенов, только для учёта расхода: по умолчанию из ModelPrices
	// по названию модели, TNVED_AI_PRICE_* — только чтобы задать свои.
	TNVEDAIAPIKey      string
	TNVEDAIBaseURL     string
	TNVEDAIModel       string
	TNVEDAIVision      bool
	TNVEDAIDailyLimit  int
	TNVEDAINamingRule  string
	TNVEDAIPriceInput  decimal.Decimal
	TNVEDAIPriceCached decimal.Decimal
	TNVEDAIPriceOutput decimal.Decimal
	// Модель для фото (TNVED_AI_VISION_MODEL, на проде gemini-3.8-flash через OpenAI-совместимый адрес
	// Gemini): описание фото, вопросы по фото, похожие товары, перевод наименования. Пусто — всё делает
	// модель TNVED_AI_MODEL, как раньше. Ключ — GEMINI_API_KEY (адрес Gemini подставляется сам); свои
	// TNVED_AI_VISION_API_KEY и TNVED_AI_VISION_BASE_URL — для другого провайдера.
	TNVEDAIVisionModel       string
	TNVEDAIVisionAPIKey      string
	TNVEDAIVisionBaseURL     string
	TNVEDAIVisionPriceInput  decimal.Decimal
	TNVEDAIVisionPriceCached decimal.Decimal
	TNVEDAIVisionPriceOutput decimal.Decimal
	// TNVEDAIEmbedModel — модель эмбеддингов на адресе и ключе модели для фото (TNVED_AI_EMBED_MODEL,
	// gemini-embedding-001): поиск похожих товаров и записей базы решений по смыслу. Пусто — только по словам.
	TNVEDAIEmbedModel string
	// TNVEDAIEffort — уровень размышлений модели агента (TNVED_AI_EFFORT: low, high, max …; пусто — по умолчанию).
	TNVEDAIEffort string
	// TNVEDAIProvider — провайдер модели агента (TNVED_AI_PROVIDER): anthropic — Claude, пусто — OpenAI-совместимый.
	TNVEDAIProvider string
	// TNVEDAIDocumentsEffort — уровень размышлений под-агентов «Документов для ввоза» (TNVED_AI_DOCUMENTS_EFFORT);
	// пусто — high: в документах точность важнее скорости, и снижение TNVED_AI_EFFORT для подбора кода их не задевает.
	TNVEDAIDocumentsEffort string
	// TNVEDDocumentsSource — откуда «Документы для ввоза» берут меры (TNVED_DOCUMENTS_SOURCE): tnved — справка
	// tnved.info и общая база (по умолчанию), local — локальная база актов (legalacts), both — сравнение (этап 4).
	TNVEDDocumentsSource string
	// TNVEDDocumentsCompareFull, TNVEDDocumentsCompareSample — в режиме both полный прогон по локальной базе
	// (второй набор под-агентов, ×2 стоимость): всегда или для доли запусков 0–1 (0.2 — каждый пятый).
	TNVEDDocumentsCompareFull   bool
	TNVEDDocumentsCompareSample float64
	// LegalActsCheckToken — токен внешнего вызова недельной проверки актов (LEGAL_ACTS_CHECK_TOKEN, заголовок
	// X-Check-Token): GitHub Actions или внешний cron; пусто — проверка только кнопкой администратора.
	LegalActsCheckToken string
	// Теневой подбор (TNVED_AI_SHADOW_*): вторая модель подбирает код параллельно с основной, сотрудник её не
	// видит, итоги сравнивает администратор в журнале агента. Без TNVED_AI_SHADOW_MODEL тени нет. Provider —
	// anthropic (Claude, ключ по умолчанию ANTHROPIC_API_KEY) или openai (OpenAI-совместимый адрес BaseURL).
	// Vision — модель смотрит фото сама; иначе получает описание от модели для фото, как основная.
	// BudgetUSD — потолок расхода тени за всё время (0 — тень выключена), DailyLimit — прогонов в сутки.
	TNVEDAIShadowProvider    string
	TNVEDAIShadowModel       string
	TNVEDAIShadowAPIKey      string
	TNVEDAIShadowBaseURL     string
	TNVEDAIShadowEffort      string
	TNVEDAIShadowVision      bool
	TNVEDAIShadowPriceInput  decimal.Decimal
	TNVEDAIShadowPriceCached decimal.Decimal
	TNVEDAIShadowPriceOutput decimal.Decimal
	TNVEDAIShadowBudgetUSD   decimal.Decimal
	TNVEDAIShadowDailyLimit  int
	// «Переводчик» (.docx): OpenAI-совместимый API, по умолчанию DeepSeek с ключом DEEPSEEK_API_KEY.
	TranslatorAIAPIKey  string
	TranslatorAIBaseURL string
	TranslatorAIModel   string
	// TavilyAPIKey — поиск в интернете для подбора кода ТН ВЭД ("" — без интернета).
	TavilyAPIKey string
	// RegistrationDisabled: запретить самостоятельную регистрацию (ALLOW_REGISTRATION=false).
	// На публичном сервере сотрудников заводит bootstrap-admin.
	RegistrationDisabled bool
	// Национальный каталог товаров («Получение NTIN»): ключи API компаний (NCT_API_KEY_<компания>, только на
	// сервере; компания → ключ), адрес (NCT_BASE_URL; у тестовой среды свой адрес и ключ), запросов в секунду
	// (NCT_RPS) и период опроса статусов заявок в минутах (NCT_POLL_MINUTES).
	NCTAPIKeys     map[string]string
	NCTBaseURL     string
	NCTRPS         float64
	NCTPollMinutes int
	// Фото товаров в Cloudflare R2 (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET): заданы все
	// четыре — фото хранятся в R2, в БД ссылка /api/photos/<ключ>; не задано ничего — data URL в БД, как раньше.
	R2AccountID       string
	R2AccessKeyID     string
	R2SecretAccessKey string
	R2Bucket          string
	// StaticDir — папка собранного сайта (STATIC_DIR, в образе /app/public): сервер сам отдаёт сайт на том же
	// домене, что и /api (Railway). Пусто — только API (локальная разработка: сайт отдаёт Vite).
	StaticDir string
	// BackgroundJobs (BACKGROUND_JOBS, по умолчанию true): false — второй экземпляр на той же базе (переезд на
	// Railway), без фоновых задач и восстановления прерванных подборов.
	BackgroundJobs bool
}

// ModelPrice — цены модели (USD за 1 млн токенов: ввод, ввод из кэша, вывод) и видит ли она фото.
type ModelPrice struct {
	Input, Cached, Output string
	Vision                bool
	// LongPrompt — ввод больше стольких токенов — все цены ×5 (Claude Haiku); 0 — цена одна.
	LongPrompt int64
}

// ModelPrices — цены известных моделей, только для учёта расхода: значения по умолчанию для TNVED_AI_PRICE_*,
// TNVED_AI_VISION_PRICE_* и TNVED_AI_SHADOW_PRICE_* (по названию модели) и цены моделей, которые администратор
// выбирает в слоте (tnvedagent/models.go). Новая модель или новая цена — строка здесь, а не переменные окружения.
var ModelPrices = map[string]ModelPrice{
	"deepseek-flash":    {Input: "0.30", Cached: "0.006", Output: "1.20", Vision: true},
	"deepseek-v4-pro":   {Input: "1.32", Cached: "0.044", Output: "3.96"},
	"claude-haiku-5-5":  {Input: "0.10", Cached: "0.01", Output: "0.50", Vision: true, LongPrompt: 100_000},
	"claude-sonnet-5-6": {Input: "2", Cached: "0.10", Output: "10", Vision: true},
	"claude-opus-5-6":   {Input: "4", Cached: "0.20", Output: "20", Vision: true},
	// Цены с 2027-01-01; до этой даты вводные, вдвое ниже (0.75 / 0.075 / 3.75).
	"gemini-3.8-flash": {Input: "1.50", Cached: "0.15", Output: "7.50", Vision: true},
}

// geminiBaseURL — OpenAI-совместимый адрес Gemini: подставляется модели для фото вместе с ключом GEMINI_API_KEY.
const geminiBaseURL = "https://generativelanguage.googleapis.com/v1beta/openai"

func Load() (Config, error) {
	ttlHours, err := positiveIntEnv("SESSION_TTL_HOURS", 24)
	if err != nil {
		return Config{}, err
	}

	cookieSecure, err := boolEnv("COOKIE_SECURE", false)
	if err != nil {
		return Config{}, err
	}

	allowRegistration, err := boolEnv("ALLOW_REGISTRATION", true)
	if err != nil {
		return Config{}, err
	}

	compareFull, err := boolEnv("TNVED_DOCUMENTS_COMPARE_FULL", false)
	if err != nil {
		return Config{}, err
	}
	backgroundJobs, err := boolEnv("BACKGROUND_JOBS", true)
	if err != nil {
		return Config{}, err
	}
	nctRPS, err := strconv.ParseFloat(stringEnv("NCT_RPS", "1"), 64)
	if err != nil || nctRPS <= 0 {
		return Config{}, fmt.Errorf("NCT_RPS must be a positive number")
	}
	nctPollMinutes, err := positiveIntEnv("NCT_POLL_MINUTES", 5)
	if err != nil {
		return Config{}, err
	}
	compareSample, err := strconv.ParseFloat(stringEnv("TNVED_DOCUMENTS_COMPARE_FULL_SAMPLE", "0"), 64)
	if err != nil || compareSample < 0 || compareSample > 1 {
		return Config{}, fmt.Errorf("TNVED_DOCUMENTS_COMPARE_FULL_SAMPLE must be a number from 0 to 1")
	}

	ceramicsVision, err := boolEnv("CERAMICS_AI_VISION", true)
	if err != nil {
		return Config{}, err
	}

	tnvedVision, err := boolEnv("TNVED_AI_VISION", true)
	if err != nil {
		return Config{}, err
	}
	tnvedDailyLimit, err := positiveIntEnv("TNVED_AI_DAILY_LIMIT", 100)
	if err != nil {
		return Config{}, err
	}
	// Тень: Claude смотрит фото сам, модель без зрения (DeepSeek) получает описание фото, как основная.
	shadowProvider := strings.ToLower(stringEnv("TNVED_AI_SHADOW_PROVIDER", "anthropic"))
	shadowAPIKey := stringEnv("TNVED_AI_SHADOW_API_KEY", providerAPIKey(shadowProvider))
	shadowVision, err := boolEnv("TNVED_AI_SHADOW_VISION", shadowProvider == "anthropic")
	if err != nil {
		return Config{}, err
	}
	shadowDailyLimit, err := positiveIntEnv("TNVED_AI_SHADOW_DAILY_LIMIT", 50)
	if err != nil {
		return Config{}, err
	}
	tnvedModel := stringEnv("TNVED_AI_MODEL", "deepseek-flash")
	visionModel := stringEnv("TNVED_AI_VISION_MODEL", "")
	shadowModel := stringEnv("TNVED_AI_SHADOW_MODEL", "")
	// Цены — по названию модели из ModelPrices; для модели не из таблицы — прежние значения по умолчанию:
	// основная и фото — DeepSeek Flash, тень — Claude Sonnet 5.6.
	mainPrices, err := envPrices("TNVED_AI_PRICE", tnvedModel, "deepseek-flash")
	if err != nil {
		return Config{}, err
	}
	visionPrices, err := envPrices("TNVED_AI_VISION_PRICE", visionModel, "deepseek-flash")
	if err != nil {
		return Config{}, err
	}
	shadowPrices, err := envPrices("TNVED_AI_SHADOW_PRICE", shadowModel, "claude-sonnet-5-6")
	if err != nil {
		return Config{}, err
	}
	shadowBudget, err := nonNegativeDecimalEnv("TNVED_AI_SHADOW_BUDGET_USD", "0")
	if err != nil {
		return Config{}, err
	}
	// TNVED_AI_PROVIDER — anthropic (Claude) или пусто (OpenAI-совместимый API, DeepSeek); ключ по умолчанию — провайдера.
	tnvedProvider := strings.ToLower(strings.TrimSpace(os.Getenv("TNVED_AI_PROVIDER")))
	tnvedAPIKey := stringEnv("TNVED_AI_API_KEY", providerAPIKey(tnvedProvider))
	tnvedBaseURL := stringEnv("TNVED_AI_BASE_URL", "https://api.deepseek.com")
	// Модель для фото: свой ключ TNVED_AI_VISION_API_KEY, иначе ключ Gemini (GEMINI_API_KEY — с ним и адрес
	// Gemini), иначе ключ и адрес основной модели, как раньше. Ключ Claude на адрес основной модели не идёт: у
	// Claude это чужой адрес (по умолчанию DeepSeek), секрет ушёл бы другому провайдеру, — модель для фото тогда
	// без ключа (не настроена), пока не задан GEMINI_API_KEY или свой адрес TNVED_AI_VISION_BASE_URL.
	visionKey, visionURL := stringEnv("TNVED_AI_VISION_API_KEY", ""), stringEnv("TNVED_AI_VISION_BASE_URL", "")
	if geminiKey := stringEnv("GEMINI_API_KEY", ""); visionKey == "" && geminiKey != "" {
		visionKey, visionURL = geminiKey, cmp.Or(visionURL, geminiBaseURL)
	} else if visionKey == "" && (tnvedProvider != "anthropic" || visionURL != "") {
		visionKey = tnvedAPIKey
	}
	visionURL = cmp.Or(visionURL, tnvedBaseURL)
	// Керамика: свои CERAMICS_AI_*; не задана ни одна из трёх — модель для фото (если у неё есть ключ), иначе DeepSeek.
	ceramicsKey, ceramicsURL, ceramicsModel := stringEnv("DEEPSEEK_API_KEY", ""), "https://api.deepseek.com", stringEnv("DEEPSEEK_MODEL", "deepseek-flash")
	if visionModel != "" && visionKey != "" && stringEnv("CERAMICS_AI_API_KEY", "")+stringEnv("CERAMICS_AI_BASE_URL", "")+stringEnv("CERAMICS_AI_MODEL", "") == "" {
		ceramicsKey, ceramicsURL, ceramicsModel = visionKey, visionURL, visionModel
	}

	// R2 задан частично — ошибка: иначе фото молча остались бы в БД.
	r2 := [4]string{stringEnv("R2_ACCOUNT_ID", ""), stringEnv("R2_ACCESS_KEY_ID", ""), stringEnv("R2_SECRET_ACCESS_KEY", ""), stringEnv("R2_BUCKET", "")}
	r2Set := 0
	for _, value := range r2 {
		if value != "" {
			r2Set++
		}
	}
	if r2Set != 0 && r2Set != len(r2) {
		return Config{}, fmt.Errorf("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET must be set together")
	}

	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if databaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required")
	}

	return Config{
		DatabaseURL: databaseURL,
		// PORT задаёт Railway; BACKEND_PORT — docker-compose.
		Port:                        stringEnv("BACKEND_PORT", stringEnv("PORT", "8080")),
		SessionCookieName:           stringEnv("SESSION_COOKIE_NAME", "import_calculator_session"),
		SessionTTL:                  time.Duration(ttlHours) * time.Hour,
		CookieSecure:                cookieSecure,
		DeepSeekAPIKey:              strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY")),
		DeepSeekModel:               stringEnv("DEEPSEEK_MODEL", "deepseek-flash"),
		PricingClaudeAPIKey:         pricingClaudeKey(tnvedProvider, tnvedAPIKey, shadowProvider, shadowAPIKey),
		PricingClaudeModel:          stringEnv("PRICING_CLAUDE_MODEL", "claude-opus-5-6"),
		CeramicsAIAPIKey:            stringEnv("CERAMICS_AI_API_KEY", ceramicsKey),
		CeramicsAIBaseURL:           stringEnv("CERAMICS_AI_BASE_URL", ceramicsURL),
		CeramicsAIModel:             stringEnv("CERAMICS_AI_MODEL", ceramicsModel),
		CeramicsAIVision:            ceramicsVision,
		TNVEDAIProvider:             tnvedProvider,
		TNVEDAIAPIKey:               tnvedAPIKey,
		TNVEDAIBaseURL:              tnvedBaseURL,
		TNVEDAIModel:                tnvedModel,
		TranslatorAIAPIKey:          stringEnv("TRANSLATOR_AI_API_KEY", strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY"))),
		TranslatorAIBaseURL:         stringEnv("TRANSLATOR_AI_BASE_URL", "https://api.deepseek.com"),
		TranslatorAIModel:           stringEnv("TRANSLATOR_AI_MODEL", stringEnv("DEEPSEEK_MODEL", "deepseek-flash")),
		TavilyAPIKey:                strings.TrimSpace(os.Getenv("TAVILY_API_KEY")),
		TNVEDAIEffort:               strings.ToLower(strings.TrimSpace(os.Getenv("TNVED_AI_EFFORT"))),
		TNVEDAIDocumentsEffort:      strings.ToLower(stringEnv("TNVED_AI_DOCUMENTS_EFFORT", "high")),
		TNVEDDocumentsSource:        strings.ToLower(stringEnv("TNVED_DOCUMENTS_SOURCE", "tnved")),
		TNVEDDocumentsCompareFull:   compareFull,
		TNVEDDocumentsCompareSample: compareSample,
		LegalActsCheckToken:         strings.TrimSpace(os.Getenv("LEGAL_ACTS_CHECK_TOKEN")),
		TNVEDAIVision:               tnvedVision,
		TNVEDAIDailyLimit:           tnvedDailyLimit,
		TNVEDAINamingRule:           strings.TrimSpace(os.Getenv("TNVED_AI_NAMING_RULE")),
		TNVEDAIPriceInput:           mainPrices[0],
		TNVEDAIPriceCached:          mainPrices[1],
		TNVEDAIPriceOutput:          mainPrices[2],
		TNVEDAIVisionModel:          visionModel,
		TNVEDAIVisionAPIKey:         visionKey,
		TNVEDAIVisionBaseURL:        visionURL,
		TNVEDAIVisionPriceInput:     visionPrices[0],
		TNVEDAIVisionPriceCached:    visionPrices[1],
		TNVEDAIVisionPriceOutput:    visionPrices[2],
		TNVEDAIEmbedModel:           strings.TrimSpace(os.Getenv("TNVED_AI_EMBED_MODEL")),
		TNVEDAIShadowProvider:       shadowProvider,
		TNVEDAIShadowModel:          shadowModel,
		TNVEDAIShadowAPIKey:         shadowAPIKey,
		TNVEDAIShadowBaseURL:        strings.TrimSpace(os.Getenv("TNVED_AI_SHADOW_BASE_URL")),
		TNVEDAIShadowEffort:         strings.ToLower(stringEnv("TNVED_AI_SHADOW_EFFORT", "high")),
		TNVEDAIShadowVision:         shadowVision,
		TNVEDAIShadowPriceInput:     shadowPrices[0],
		TNVEDAIShadowPriceCached:    shadowPrices[1],
		TNVEDAIShadowPriceOutput:    shadowPrices[2],
		TNVEDAIShadowBudgetUSD:      shadowBudget,
		TNVEDAIShadowDailyLimit:     shadowDailyLimit,
		RegistrationDisabled:        !allowRegistration,
		NCTAPIKeys:                  nctAPIKeys(os.Environ()),
		NCTBaseURL:                  stringEnv("NCT_BASE_URL", "https://nationalcatalog.kz/gwp"),
		NCTRPS:                      nctRPS,
		NCTPollMinutes:              nctPollMinutes,
		R2AccountID:                 r2[0],
		R2AccessKeyID:               r2[1],
		R2SecretAccessKey:           r2[2],
		R2Bucket:                    r2[3],
		StaticDir:                   stringEnv("STATIC_DIR", ""),
		BackgroundJobs:              backgroundJobs,
	}, nil
}

// providerAPIKey — ключ по умолчанию: ANTHROPIC_API_KEY для Claude, иначе DEEPSEEK_API_KEY.
func providerAPIKey(provider string) string {
	if provider == "anthropic" {
		return strings.TrimSpace(os.Getenv("ANTHROPIC_API_KEY"))
	}
	return strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY"))
}

func stringEnv(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

func positiveIntEnv(name string, fallback int) (int, error) {
	value := stringEnv(name, strconv.Itoa(fallback))
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer", name)
	}
	return parsed, nil
}

func boolEnv(name string, fallback bool) (bool, error) {
	value := stringEnv(name, strconv.FormatBool(fallback))
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s must be true or false", name)
	}
	return parsed, nil
}

// envPrices — цены модели слота (ввод, ввод из кэша, вывод): переменные prefix_INPUT, prefix_CACHED и
// prefix_OUTPUT, иначе таблица ModelPrices по названию модели. Модели в таблице нет — цены модели fallback и
// строка в логе: расход (а у тени и бюджет) посчитается неточно, пока цены не заданы.
func envPrices(prefix, model, fallback string) ([3]decimal.Decimal, error) {
	price, known := ModelPrices[model]
	if !known {
		price = ModelPrices[fallback]
		if model != "" && (stringEnv(prefix+"_INPUT", "") == "" || stringEnv(prefix+"_CACHED", "") == "" || stringEnv(prefix+"_OUTPUT", "") == "") {
			log.Printf("config: цены модели %s неизвестны, расход считается по ценам %s: задайте %s_INPUT, _CACHED, _OUTPUT или добавьте модель в config.ModelPrices", model, fallback, prefix)
		}
	}
	var prices [3]decimal.Decimal
	for i, part := range [3][2]string{{"_INPUT", price.Input}, {"_CACHED", price.Cached}, {"_OUTPUT", price.Output}} {
		value, err := nonNegativeDecimalEnv(prefix+part[0], part[1])
		if err != nil {
			return prices, err
		}
		prices[i] = value
	}
	return prices, nil
}

func nonNegativeDecimalEnv(name, fallback string) (decimal.Decimal, error) {
	parsed, err := decimal.NewFromString(strings.ReplaceAll(stringEnv(name, fallback), ",", "."))
	if err != nil || parsed.IsNegative() {
		return decimal.Zero, fmt.Errorf("%s must be a non-negative number", name)
	}
	return parsed, nil
}

// pricingClaudeKey — ключ Claude для подбора цен: PRICING_CLAUDE_API_KEY, иначе ANTHROPIC_API_KEY, иначе ключ
// агента или тени, если они на Claude (на проде ключ Claude задан как TNVED_AI_API_KEY — второй не нужен).
func pricingClaudeKey(agentProvider, agentKey, shadowProvider, shadowKey string) string {
	if key := stringEnv("PRICING_CLAUDE_API_KEY", providerAPIKey("anthropic")); key != "" {
		return key
	}
	if agentProvider == "anthropic" && agentKey != "" {
		return agentKey
	}
	if shadowProvider == "anthropic" {
		return shadowKey
	}
	return ""
}

// nctAPIKeys — ключи НКТ компаний из переменных NCT_API_KEY_<компания>: компания — хвост имени («357»).
// Пустые значения пропускаются.
func nctAPIKeys(environ []string) map[string]string {
	keys := map[string]string{}
	for _, entry := range environ {
		name, value, _ := strings.Cut(entry, "=")
		company, ok := strings.CutPrefix(name, "NCT_API_KEY_")
		if value = strings.TrimSpace(value); ok && company != "" && value != "" {
			if shown, named := nctCompanyNames[company]; named {
				company = shown
			}
			keys[company] = value
		}
	}
	return keys
}

// nctCompanyNames — как компания называется для сотрудника, если имя переменной на хостинге пришлось писать
// латиницей или заглавными: NCT_API_KEY_LIDER — компания «Лидер», NCT_API_KEY_EAST — «East».
var nctCompanyNames = map[string]string{"LIDER": "Лидер", "EAST": "East"}
