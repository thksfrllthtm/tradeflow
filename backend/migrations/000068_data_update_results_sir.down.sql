DELETE FROM data_update_results WHERE dataset = 'sir';
ALTER TABLE data_update_results DROP CONSTRAINT data_update_results_dataset_check;
ALTER TABLE data_update_results ADD CONSTRAINT data_update_results_dataset_check
    CHECK (dataset IN ('nomenclature', 'kz', 'antidumping', 'trademarks'));
