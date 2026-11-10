-- Время работы модели за весь разговор (сумма ходов, без пауз сотрудника): у основной модели и у тени.
-- У прежних подборов его не считали — NULL (журнал показывает время до первого итога), у новых с 0 и растёт с каждым ходом.
ALTER TABLE tnved_agent_sessions ADD COLUMN work_seconds DOUBLE PRECISION;
ALTER TABLE tnved_agent_sessions ALTER COLUMN work_seconds SET DEFAULT 0;
ALTER TABLE tnved_agent_shadow_runs ADD COLUMN work_seconds DOUBLE PRECISION;
ALTER TABLE tnved_agent_shadow_runs ALTER COLUMN work_seconds SET DEFAULT 0;
