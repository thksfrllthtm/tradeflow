package config

import (
	"fmt"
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
	// (по умолчанию ANTHROPIC_API_KEY, затем ключ агента или тени на Claude), модель PRICING_CLAUDE_MODEL (по умолчанию claude-opus-5-5).
	PricingClaudeAPIKey string
	PricingClaudeModel  string
	// Ceramics module AI: any OpenAI-compatible Chat Completions API. Empty key and model fall
	// back to DeepSeek; CeramicsAIVision sends product photos (deepseek-flash accepts images).
	CeramicsAIAPIKey  string
	CeramicsAIBaseURL string
	CeramicsAIModel   string
	CeramicsAIVision  bool
	// ИИ-агент подбора кода ТН ВЭД: OpenAI-совместимый API с инструментами (по умолчанию
	// DeepSeek Flash). Цены — USD за 1 млн токенов, только для учёта расхода.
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
	// модель TNVED_AI_MODEL, как раньше.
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
	prices := map[string]decimal.Decimal{}
	for name, fallback := range map[string]string{
		"TNVED_AI_PRICE_INPUT": "0.30", "TNVED_AI_PRICE_CACHED": "0.006", "TNVED_AI_PRICE_OUTPUT": "1.20",
		"TNVED_AI_VISION_PRICE_INPUT": "0.30", "TNVED_AI_VISION_PRICE_CACHED": "0.006", "TNVED_AI_VISION_PRICE_OUTPUT": "1.20",
		// Цены тени по умолчанию — Claude Sonnet 5.5 (прайс Anthropic, 2026-10).
		"TNVED_AI_SHADOW_PRICE_INPUT": "2", "TNVED_AI_SHADOW_PRICE_CACHED": "0.20", "TNVED_AI_SHADOW_PRICE_OUTPUT": "10",
		"TNVED_AI_SHADOW_BUDGET_USD": "0",
	} {
		value, err := nonNegativeDecimalEnv(name, fallback)
		if err != nil {
			return Config{}, err
		}
		prices[name] = value
	}
	// TNVED_AI_PROVIDER — anthropic (Claude) или пусто (OpenAI-совместимый API, DeepSeek); ключ по умолчанию — провайдера.
	tnvedProvider := strings.ToLower(strings.TrimSpace(os.Getenv("TNVED_AI_PROVIDER")))
	tnvedAPIKey := stringEnv("TNVED_AI_API_KEY", providerAPIKey(tnvedProvider))
	tnvedBaseURL := stringEnv("TNVED_AI_BASE_URL", "https://api.deepseek.com")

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
		PricingClaudeModel:          stringEnv("PRICING_CLAUDE_MODEL", "claude-opus-5-5"),
		CeramicsAIAPIKey:            stringEnv("CERAMICS_AI_API_KEY", strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY"))),
		CeramicsAIBaseURL:           stringEnv("CERAMICS_AI_BASE_URL", "https://api.deepseek.com"),
		CeramicsAIModel:             stringEnv("CERAMICS_AI_MODEL", stringEnv("DEEPSEEK_MODEL", "deepseek-flash")),
		CeramicsAIVision:            ceramicsVision,
		TNVEDAIProvider:             tnvedProvider,
		TNVEDAIAPIKey:               tnvedAPIKey,
		TNVEDAIBaseURL:              tnvedBaseURL,
		TNVEDAIModel:                stringEnv("TNVED_AI_MODEL", "deepseek-flash"),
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
		TNVEDAIPriceInput:           prices["TNVED_AI_PRICE_INPUT"],
		TNVEDAIPriceCached:          prices["TNVED_AI_PRICE_CACHED"],
		TNVEDAIPriceOutput:          prices["TNVED_AI_PRICE_OUTPUT"],
		TNVEDAIVisionModel:          strings.TrimSpace(os.Getenv("TNVED_AI_VISION_MODEL")),
		TNVEDAIVisionAPIKey:         stringEnv("TNVED_AI_VISION_API_KEY", tnvedAPIKey),
		TNVEDAIVisionBaseURL:        stringEnv("TNVED_AI_VISION_BASE_URL", tnvedBaseURL),
		TNVEDAIVisionPriceInput:     prices["TNVED_AI_VISION_PRICE_INPUT"],
		TNVEDAIVisionPriceCached:    prices["TNVED_AI_VISION_PRICE_CACHED"],
		TNVEDAIVisionPriceOutput:    prices["TNVED_AI_VISION_PRICE_OUTPUT"],
		TNVEDAIEmbedModel:           strings.TrimSpace(os.Getenv("TNVED_AI_EMBED_MODEL")),
		TNVEDAIShadowProvider:       shadowProvider,
		TNVEDAIShadowModel:          strings.TrimSpace(os.Getenv("TNVED_AI_SHADOW_MODEL")),
		TNVEDAIShadowAPIKey:         shadowAPIKey,
		TNVEDAIShadowBaseURL:        strings.TrimSpace(os.Getenv("TNVED_AI_SHADOW_BASE_URL")),
		TNVEDAIShadowEffort:         strings.ToLower(stringEnv("TNVED_AI_SHADOW_EFFORT", "high")),
		TNVEDAIShadowVision:         shadowVision,
		TNVEDAIShadowPriceInput:     prices["TNVED_AI_SHADOW_PRICE_INPUT"],
		TNVEDAIShadowPriceCached:    prices["TNVED_AI_SHADOW_PRICE_CACHED"],
		TNVEDAIShadowPriceOutput:    prices["TNVED_AI_SHADOW_PRICE_OUTPUT"],
		TNVEDAIShadowBudgetUSD:      prices["TNVED_AI_SHADOW_BUDGET_USD"],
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
