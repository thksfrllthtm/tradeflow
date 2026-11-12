DROP TABLE nct_oktru_choices;
DROP TABLE nct_status_history;
DROP TABLE nct_rows;
DROP TABLE nct_batches;
DROP TABLE nct_dictionary_items;
DELETE FROM app_settings WHERE key = 'nct.settings';
