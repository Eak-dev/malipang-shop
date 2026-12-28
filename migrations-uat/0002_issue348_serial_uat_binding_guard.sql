-- Provision the digest only in the approved synthetic UAT D1.
CREATE TABLE IF NOT EXISTS issue348_uat_binding_guard (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    binding_sha256 TEXT NOT NULL
        CHECK (length(CAST(binding_sha256 AS BLOB)) = 64 AND length(binding_sha256) = 64
            AND binding_sha256 NOT GLOB '*[^0-9a-f]*')
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_binding_no_replace
BEFORE INSERT ON issue348_uat_binding_guard
WHEN EXISTS (SELECT 1 FROM issue348_uat_binding_guard)
BEGIN
    SELECT RAISE(ABORT, 'UAT binding already exists');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_binding_no_update
BEFORE UPDATE ON issue348_uat_binding_guard
BEGIN
    SELECT RAISE(ABORT, 'UAT binding is immutable');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_binding_no_delete
BEFORE DELETE ON issue348_uat_binding_guard
BEGIN
    SELECT RAISE(ABORT, 'UAT binding is retained');
END;
