-- An approval is recorded by an independent UAT operator after checking the
-- deployed version, exact resources and writer isolation. The Worker only
-- reads it. An unapplied or empty table grants no provider access.
CREATE TABLE IF NOT EXISTS issue348_uat_origin_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB)) = 36 AND length(worker_version) = 36
        AND substr(worker_version,9,1) = '-' AND substr(worker_version,14,1) = '-'
        AND substr(worker_version,19,1) = '-' AND substr(worker_version,24,1) = '-'
        AND length(replace(worker_version,'-','')) = 32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB)) = 64 AND length(binding_sha256) = 64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(CAST(writer_sha256 AS BLOB)) = 64 AND length(writer_sha256) = 64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB)) = 64
        AND length(isolation_evidence_sha256) = 64 AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version, isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_approval_insert
BEFORE INSERT ON issue348_uat_origin_approvals
WHEN NEW.revoked_at IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM issue348_uat_binding_guard WHERE singleton=1 AND binding_sha256=NEW.binding_sha256)
  OR EXISTS (SELECT 1 FROM issue348_uat_origin_approvals WHERE rowid=NEW.rowid
      OR (worker_version=NEW.worker_version AND isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN
    SELECT RAISE(ABORT, 'UAT origin approval invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_approval_revoke
BEFORE UPDATE ON issue348_uat_origin_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version
  OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
  OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.expires_at IS NOT NEW.expires_at
  OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN
    SELECT RAISE(ABORT, 'UAT origin approval retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_approval_no_delete
BEFORE DELETE ON issue348_uat_origin_approvals
BEGIN
    SELECT RAISE(ABORT, 'UAT origin approval retained');
END;
