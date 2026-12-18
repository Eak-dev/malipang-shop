-- #348 synthetic UAT only. Independent of the serial draft tables and barriers.
CREATE TABLE IF NOT EXISTS issue348_uat_round_identity (
    run_key TEXT NOT NULL PRIMARY KEY
        CHECK (length(CAST(run_key AS BLOB)) = 64 AND length(run_key) = 64
            AND run_key NOT GLOB '*[^0-9a-f]*'),
    scope_sha256 TEXT NOT NULL
        CHECK (length(CAST(scope_sha256 AS BLOB)) = 64 AND length(scope_sha256) = 64
            AND scope_sha256 NOT GLOB '*[^0-9a-f]*'),
    round_id TEXT NOT NULL UNIQUE
        CHECK (length(CAST(round_id AS BLOB)) = 36 AND length(round_id) = 36
            AND substr(round_id, 9, 1) = '-'
            AND substr(round_id, 14, 1) = '-'
            AND substr(round_id, 19, 1) = '-'
            AND substr(round_id, 24, 1) = '-'
            AND length(replace(round_id, '-', '')) = 32
            AND replace(round_id, '-', '') NOT GLOB '*[^0-9a-f]*')
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_identity_no_replace
BEFORE INSERT ON issue348_uat_round_identity
WHEN EXISTS (
    SELECT 1 FROM issue348_uat_round_identity
    WHERE run_key = NEW.run_key OR round_id = NEW.round_id
)
BEGIN
    SELECT RAISE(ABORT, 'UAT round identity already exists');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_identity_no_update
BEFORE UPDATE ON issue348_uat_round_identity
BEGIN
    SELECT RAISE(ABORT, 'UAT round identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_identity_no_delete
BEFORE DELETE ON issue348_uat_round_identity
BEGIN
    SELECT RAISE(ABORT, 'UAT round identity is retained');
END;
