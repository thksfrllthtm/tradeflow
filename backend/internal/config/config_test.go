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
// если они на Claude (на Render ключ Claude лежит в TNVED_AI_API_KEY).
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
