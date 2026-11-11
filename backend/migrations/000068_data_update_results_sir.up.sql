-- «Обновление данных»: что изменилось при загрузке профилей СУР. Результат — объект по номерам профилей,
-- каждая загрузка заменяет запись своего профиля.
ALTER TABLE data_update_results DROP CONSTRAINT data_update_results_dataset_check;
ALTER TABLE data_update_results ADD CONSTRAINT data_update_results_dataset_check
    CHECK (dataset IN ('nomenclature', 'kz', 'antidumping', 'trademarks', 'sir'));
