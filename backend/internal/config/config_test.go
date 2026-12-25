package config

import "testing"

// Основная модель — Claude, тень — DeepSeek: ключи по умолчанию берутся у своего провайдера, тень без зрения
// получает описание фото.
func TestProviderDefaults(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	t.Setenv("ANTHROPIC_API_KEY", "claude-key")
	t.Setenv("DEEPSEEK_API_KEY", "deepseek-key")
	t.Setenv("TNVED_AI_PROVIDER", "Anthropic")
	t.Setenv("TNVED_AI_SHADOW_PROVIDER", "deepseek")
	t.Setenv("TNVED_AI_API_KEY", "")
	t.Setenv("TNVED_AI_SHADOW_API_KEY", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TNVEDAIProvider != "anthropic" || cfg.TNVEDAIAPIKey != "claude-key" {
		t.Fatalf("основная: %q %q", cfg.TNVEDAIProvider, cfg.TNVEDAIAPIKey)
	}
	if cfg.TNVEDAIShadowAPIKey != "deepseek-key" || cfg.TNVEDAIShadowVision {
		t.Fatalf("тень: ключ %q, фото %v", cfg.TNVEDAIShadowAPIKey, cfg.TNVEDAIShadowVision)
	}
	t.Setenv("TNVED_AI_PROVIDER", "")
	t.Setenv("TNVED_AI_SHADOW_PROVIDER", "")
	if cfg, _ = Load(); cfg.TNVEDAIAPIKey != "deepseek-key" || cfg.TNVEDAIShadowAPIKey != "claude-key" || !cfg.TNVEDAIShadowVision {
		t.Fatalf("как раньше: %q %q %v", cfg.TNVEDAIAPIKey, cfg.TNVEDAIShadowAPIKey, cfg.TNVEDAIShadowVision)
	}
}

// Ключ Claude для подбора цен: свой PRICING_CLAUDE_API_KEY, иначе ANTHROPIC_API_KEY, иначе ключ агента или тени,
// если они на Claude (на проде ключ Claude лежит в TNVED_AI_API_KEY).
func TestPricingClaudeKey(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	t.Setenv("ANTHROPIC_API_KEY", "")
	t.Setenv("PRICING_CLAUDE_API_KEY", "")
	t.Setenv("TNVED_AI_PROVIDER", "anthropic")
	t.Setenv("TNVED_AI_API_KEY", "agent-claude")
	if cfg, _ := Load(); cfg.PricingClaudeAPIKey != "agent-claude" {
		t.Fatalf("ключ агента: %q", cfg.PricingClaudeAPIKey)
	}
	t.Setenv("TNVED_AI_PROVIDER", "")
	t.Setenv("TNVED_AI_SHADOW_PROVIDER", "anthropic")
	t.Setenv("TNVED_AI_SHADOW_API_KEY", "shadow-claude")
	if cfg, _ := Load(); cfg.PricingClaudeAPIKey != "shadow-claude" {
		t.Fatalf("агент на DeepSeek — ключ тени на Claude: %q", cfg.PricingClaudeAPIKey)
	}
	t.Setenv("TNVED_AI_SHADOW_PROVIDER", "deepseek")
	if cfg, _ := Load(); cfg.PricingClaudeAPIKey != "" {
		t.Fatalf("ключ DeepSeek не годится: %q", cfg.PricingClaudeAPIKey)
	}
	t.Setenv("ANTHROPIC_API_KEY", "claude")
	t.Setenv("PRICING_CLAUDE_API_KEY", "pricing")
	if cfg, _ := Load(); cfg.PricingClaudeAPIKey != "pricing" {
		t.Fatalf("свой ключ: %q", cfg.PricingClaudeAPIKey)
	}
}

// Цены моделей — из таблицы ModelPrices по названию модели; переменная окружения важнее таблицы; для модели не из
// таблицы — прежние значения по умолчанию (основная — DeepSeek Flash, тень — Claude Sonnet 5.6).
func TestPricesByModelName(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	for _, slot := range []string{"TNVED_AI_PRICE", "TNVED_AI_VISION_PRICE", "TNVED_AI_SHADOW_PRICE"} {
		for _, part := range []string{"_INPUT", "_CACHED", "_OUTPUT"} {
			t.Setenv(slot+part, "")
		}
	}
	t.Setenv("TNVED_AI_MODEL", "claude-sonnet-5-6")
	t.Setenv("TNVED_AI_VISION_MODEL", "gemini-3.8-flash")
	t.Setenv("TNVED_AI_SHADOW_MODEL", "deepseek-v4-pro")
	prices := func(cfg Config) string {
		return cfg.TNVEDAIPriceInput.String() + " " + cfg.TNVEDAIPriceCached.String() + " " + cfg.TNVEDAIPriceOutput.String() + " | " +
			cfg.TNVEDAIVisionPriceInput.String() + " " + cfg.TNVEDAIVisionPriceCached.String() + " " + cfg.TNVEDAIVisionPriceOutput.String() + " | " +
			cfg.TNVEDAIShadowPriceInput.String() + " " + cfg.TNVEDAIShadowPriceCached.String() + " " + cfg.TNVEDAIShadowPriceOutput.String()
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if got := prices(cfg); got != "2 0.1 10 | 1.5 0.15 7.5 | 1.32 0.044 3.96" {
		t.Fatalf("из таблицы: %s", got)
	}
	t.Setenv("TNVED_AI_PRICE_OUTPUT", "12")
	t.Setenv("TNVED_AI_SHADOW_PRICE_INPUT", "0")
	if cfg, _ = Load(); prices(cfg) != "2 0.1 12 | 1.5 0.15 7.5 | 0 0.044 3.96" {
		t.Fatalf("переменная важнее таблицы: %s", prices(cfg))
	}
	t.Setenv("TNVED_AI_PRICE_OUTPUT", "")
	t.Setenv("TNVED_AI_SHADOW_PRICE_INPUT", "")
	t.Setenv("TNVED_AI_MODEL", "new-model")
	t.Setenv("TNVED_AI_VISION_MODEL", "")
	t.Setenv("TNVED_AI_SHADOW_MODEL", "new-shadow")
	if cfg, _ = Load(); prices(cfg) != "0.3 0.006 1.2 | 0.3 0.006 1.2 | 2 0.1 10" {
		t.Fatalf("модель не из таблицы: %s", prices(cfg))
	}
}

// Модель для фото: ключ GEMINI_API_KEY приносит и адрес Gemini; свой TNVED_AI_VISION_API_KEY — адрес основной
// модели, как раньше. Керамика без своих CERAMICS_AI_* берёт модель для фото, с любой из них или без модели
// для фото — DeepSeek.
func TestGeminiKeyAndCeramicsDefaults(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	for _, name := range []string{
		"TNVED_AI_PROVIDER", "TNVED_AI_API_KEY", "TNVED_AI_BASE_URL", "TNVED_AI_VISION_API_KEY", "TNVED_AI_VISION_BASE_URL",
		"CERAMICS_AI_API_KEY", "CERAMICS_AI_BASE_URL", "CERAMICS_AI_MODEL", "DEEPSEEK_MODEL", "ANTHROPIC_API_KEY",
	} {
		t.Setenv(name, "")
	}
	t.Setenv("DEEPSEEK_API_KEY", "deepseek-key")
	t.Setenv("GEMINI_API_KEY", "gemini-key")
	t.Setenv("TNVED_AI_VISION_MODEL", "gemini-3.8-flash")
	photo := func(cfg Config) string {
		return cfg.TNVEDAIVisionAPIKey + " " + cfg.TNVEDAIVisionBaseURL + " | " + cfg.CeramicsAIAPIKey + " " + cfg.CeramicsAIBaseURL + " " + cfg.CeramicsAIModel
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if got := photo(cfg); got != "gemini-key "+geminiBaseURL+" | gemini-key "+geminiBaseURL+" gemini-3.8-flash" {
		t.Fatalf("ключ Gemini: %s", got)
	}
	t.Setenv("CERAMICS_AI_MODEL", "deepseek-v4-pro")
	if cfg, _ = Load(); photo(cfg) != "gemini-key "+geminiBaseURL+" | deepseek-key https://api.deepseek.com deepseek-v4-pro" {
		t.Fatalf("своя модель керамики: %s", photo(cfg))
	}
	t.Setenv("CERAMICS_AI_MODEL", "")
	t.Setenv("TNVED_AI_VISION_API_KEY", "own-key")
	if cfg, _ = Load(); photo(cfg) != "own-key https://api.deepseek.com | own-key https://api.deepseek.com gemini-3.8-flash" {
		t.Fatalf("свой ключ модели для фото: %s", photo(cfg))
	}
	t.Setenv("TNVED_AI_VISION_API_KEY", "")
	t.Setenv("TNVED_AI_VISION_MODEL", "")
	if cfg, _ = Load(); photo(cfg) != "gemini-key "+geminiBaseURL+" | deepseek-key https://api.deepseek.com deepseek-flash" {
		t.Fatalf("без модели для фото: %s", photo(cfg))
	}
	// Основная — Claude, ключа Gemini нет: ключ Claude на адрес DeepSeek не уходит (модель для фото без ключа),
	// керамика остаётся на DeepSeek.
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv("TNVED_AI_VISION_MODEL", "gemini-3.8-flash")
	t.Setenv("TNVED_AI_PROVIDER", "anthropic")
	t.Setenv("ANTHROPIC_API_KEY", "claude-key")
	if cfg, _ = Load(); photo(cfg) != " https://api.deepseek.com | deepseek-key https://api.deepseek.com deepseek-flash" {
		t.Fatalf("Claude без ключа Gemini: %s", photo(cfg))
	}
	// Свой адрес модели для фото без своего ключа — ключ основной модели, как раньше; с ключом Gemini — он.
	t.Setenv("TNVED_AI_VISION_BASE_URL", "https://vision.example/v1")
	if cfg, _ = Load(); photo(cfg) != "claude-key https://vision.example/v1 | claude-key https://vision.example/v1 gemini-3.8-flash" {
		t.Fatalf("свой адрес модели для фото: %s", photo(cfg))
	}
	t.Setenv("GEMINI_API_KEY", "gemini-key")
	if cfg, _ = Load(); photo(cfg) != "gemini-key https://vision.example/v1 | gemini-key https://vision.example/v1 gemini-3.8-flash" {
		t.Fatalf("ключ Gemini и свой адрес: %s", photo(cfg))
	}
}

// Переменные прода до переименования: ключ Claude в TNVED_AI_API_KEY, свои ключ, адрес и цены модели для фото,
// свои CERAMICS_AI_*. После выкладки ничего не меняется: таблица цен и GEMINI_API_KEY в это не вмешиваются.
func TestOldProductionNamesStillWork(t *testing.T) {
	for name, value := range map[string]string{
		"DATABASE_URL": "postgres://localhost/test", "ANTHROPIC_API_KEY": "", "GEMINI_API_KEY": "", "PRICING_CLAUDE_API_KEY": "",
		"TNVED_AI_BASE_URL": "", "TNVED_AI_SHADOW_API_KEY": "", "DEEPSEEK_MODEL": "", "DEEPSEEK_API_KEY": "deepseek-key",
		"TNVED_AI_PROVIDER": "anthropic", "TNVED_AI_API_KEY": "claude-key", "TNVED_AI_MODEL": "claude-sonnet-5-6",
		"TNVED_AI_PRICE_INPUT": "2", "TNVED_AI_PRICE_CACHED": "0.10", "TNVED_AI_PRICE_OUTPUT": "10",
		"TNVED_AI_VISION_MODEL": "gemini-3.8-flash", "TNVED_AI_VISION_API_KEY": "vision-key", "TNVED_AI_VISION_BASE_URL": geminiBaseURL,
		"TNVED_AI_VISION_PRICE_INPUT": "0.75", "TNVED_AI_VISION_PRICE_CACHED": "0.075", "TNVED_AI_VISION_PRICE_OUTPUT": "3.75",
		"TNVED_AI_SHADOW_PROVIDER": "deepseek", "TNVED_AI_SHADOW_MODEL": "deepseek-v4-pro",
		"TNVED_AI_SHADOW_PRICE_INPUT": "1.32", "TNVED_AI_SHADOW_PRICE_CACHED": "0.044", "TNVED_AI_SHADOW_PRICE_OUTPUT": "3.96",
		"CERAMICS_AI_API_KEY": "ceramics-key", "CERAMICS_AI_BASE_URL": "https://ceramics.example/v1", "CERAMICS_AI_MODEL": "ceramics-model",
	} {
		t.Setenv(name, value)
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TNVEDAIAPIKey != "claude-key" || cfg.PricingClaudeAPIKey != "claude-key" || cfg.TNVEDAIShadowAPIKey != "deepseek-key" {
		t.Fatalf("ключи: %q %q %q", cfg.TNVEDAIAPIKey, cfg.PricingClaudeAPIKey, cfg.TNVEDAIShadowAPIKey)
	}
	if cfg.TNVEDAIVisionAPIKey != "vision-key" || cfg.TNVEDAIVisionBaseURL != geminiBaseURL {
		t.Fatalf("модель для фото: %q %q", cfg.TNVEDAIVisionAPIKey, cfg.TNVEDAIVisionBaseURL)
	}
	if got := cfg.TNVEDAIVisionPriceInput.String() + " " + cfg.TNVEDAIVisionPriceCached.String() + " " + cfg.TNVEDAIVisionPriceOutput.String(); got != "0.75 0.075 3.75" {
		t.Fatalf("свои цены модели для фото важнее таблицы: %s", got)
	}
	if cfg.CeramicsAIAPIKey != "ceramics-key" || cfg.CeramicsAIBaseURL != "https://ceramics.example/v1" || cfg.CeramicsAIModel != "ceramics-model" {
		t.Fatalf("керамика: %q %q %q", cfg.CeramicsAIAPIKey, cfg.CeramicsAIBaseURL, cfg.CeramicsAIModel)
	}
}

// Ключи НКТ: компания — хвост имени NCT_API_KEY_<компания>; пустые и прежний NCT_API_KEY без компании не берутся.
func TestNCTAPIKeys(t *testing.T) {
	got := nctAPIKeys([]string{"NCT_API_KEY_357= key-357 ", "NCT_API_KEY_Альфа=a=b", "NCT_API_KEY_EMPTY=", "NCT_API_KEY=old", "NCT_API_KEY_=x", "PATH=/bin"})
	if len(got) != 2 || got["357"] != "key-357" || got["Альфа"] != "a=b" {
		t.Fatalf("%v", got)
	}
	// Имя переменной на хостинге — латиницей; сотрудник видит компанию по-русски.
	if got := nctAPIKeys([]string{"NCT_API_KEY_LIDER=key-lider"}); len(got) != 1 || got["Лидер"] != "key-lider" {
		t.Fatalf("%v", got)
	}
}

// Фоновые задачи по умолчанию включены; BACKGROUND_JOBS=false — второй экземпляр на той же базе.
func TestBackgroundJobs(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	t.Setenv("BACKGROUND_JOBS", "")
	if cfg, err := Load(); err != nil || !cfg.BackgroundJobs {
		t.Fatalf("по умолчанию: %v %v", cfg.BackgroundJobs, err)
	}
	t.Setenv("BACKGROUND_JOBS", "false")
	if cfg, err := Load(); err != nil || cfg.BackgroundJobs {
		t.Fatalf("выключено: %v %v", cfg.BackgroundJobs, err)
	}
}

// R2: ничего не задано — выключено, задано всё — включено, задано частично — ошибка запуска.
func TestR2AllOrNothing(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/test")
	names := []string{"R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"}
	for _, name := range names {
		t.Setenv(name, "")
	}
	if cfg, err := Load(); err != nil || cfg.R2AccountID != "" {
		t.Fatalf("без R2: %q %v", cfg.R2AccountID, err)
	}
	t.Setenv("R2_ACCOUNT_ID", "account")
	if _, err := Load(); err == nil {
		t.Fatal("частично заданный R2 должен быть ошибкой")
	}
	for _, name := range names {
		t.Setenv(name, "value-"+name)
	}
	if cfg, err := Load(); err != nil || cfg.R2Bucket != "value-R2_BUCKET" || cfg.R2SecretAccessKey != "value-R2_SECRET_ACCESS_KEY" {
		t.Fatalf("с R2: %+v %v", cfg, err)
	}
}
