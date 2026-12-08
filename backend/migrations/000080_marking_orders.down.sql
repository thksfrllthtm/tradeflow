ALTER TABLE marking_files
    DROP COLUMN IF EXISTS client,
    DROP COLUMN IF EXISTS checked_count,
    DROP COLUMN IF EXISTS checked_rows,
    DROP COLUMN IF EXISTS sent_count,
    DROP COLUMN IF EXISTS processing_count,
    DROP COLUMN IF EXISTS received_count;
