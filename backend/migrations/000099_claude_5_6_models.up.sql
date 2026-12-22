-- Claude Sonnet и Opus 5.5 в списках выбора заменены на 5.6 (цены те же): сохранённый выбор администратора
-- («Обновление данных») переезжает на ту же модель новой версии.
UPDATE app_settings SET value = 'claude-sonnet-5-6', updated_at = now() WHERE value = 'claude-sonnet-5-5';
UPDATE app_settings SET value = 'claude-opus-5-6', updated_at = now() WHERE value = 'claude-opus-5-5';
