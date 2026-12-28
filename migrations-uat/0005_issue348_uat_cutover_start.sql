-- Dedicated UAT approval for the first cutover pause and the immutable
-- record linking the canonical claim to the exact worker/provider grant.
CREATE TABLE IF NOT EXISTS issue348_uat_cutover_start_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB))=36 AND substr(worker_version,9,1)='-'
      AND substr(worker_version,14,1)='-' AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
      AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    operation_token TEXT NOT NULL CHECK (length(CAST(operation_token AS BLOB))=36 AND substr(operation_token,9,1)='-'
      AND substr(operation_token,14,1)='-' AND substr(operation_token,19,1)='-' AND substr(operation_token,24,1)='-'
      AND length(replace(operation_token,'-',''))=32 AND replace(operation_token,'-','') NOT GLOB '*[^0-9a-f]*'),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(CAST(writer_sha256 AS BLOB))=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB))=64
      AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    notice_sheet_id INTEGER NOT NULL CHECK (notice_sheet_id BETWEEN 0 AND 2147483647),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version,operation_token,isolation_evidence_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_cutover_starts (
    operation_token TEXT PRIMARY KEY NOT NULL,
    worker_version TEXT NOT NULL,
    isolation_evidence_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    notice_stamp TEXT,
    notice_identity TEXT,
    held_at TEXT,
    CHECK ((notice_stamp IS NULL AND notice_identity IS NULL AND held_at IS NULL) OR
      (notice_stamp IS NOT NULL AND length(notice_stamp)>0 AND notice_identity IS NOT NULL AND length(notice_identity)>0
       AND held_at IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',held_at) IS held_at)),
    FOREIGN KEY (worker_version,operation_token,isolation_evidence_sha256)
      REFERENCES issue348_uat_cutover_start_approvals (worker_version,operation_token,isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_approval_insert
BEFORE INSERT ON issue348_uat_cutover_start_approvals
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_binding_guard WHERE singleton=1 AND binding_sha256=NEW.binding_sha256)
 OR EXISTS (SELECT 1 FROM issue348_uat_cutover_start_approvals p WHERE p.rowid=NEW.rowid OR
  (p.worker_version=NEW.worker_version AND p.operation_token=NEW.operation_token AND p.isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN SELECT RAISE(ABORT,'UAT cutover START approval invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_approval_revoke
BEFORE UPDATE ON issue348_uat_cutover_start_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.operation_token IS NOT NEW.operation_token
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.notice_sheet_id IS NOT NEW.notice_sheet_id
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT cutover START approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_approval_no_delete
BEFORE DELETE ON issue348_uat_cutover_start_approvals
BEGIN SELECT RAISE(ABORT,'UAT cutover START approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_insert
BEFORE INSERT ON issue348_uat_cutover_starts
WHEN NEW.held_at IS NOT NULL
 OR EXISTS (SELECT 1 FROM issue348_uat_cutover_starts s WHERE s.operation_token=NEW.operation_token OR s.rowid=NEW.rowid)
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_cutover_start_approvals p JOIN issue348_uat_binding_guard b
   ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
   JOIN continuous_cutover_operator o ON o.operation_token=p.operation_token AND o.origin='NEW' AND o.state='STARTING'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=p.operation_token
     AND c.state='HELD' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   WHERE p.operation_token=NEW.operation_token AND p.worker_version=NEW.worker_version
     AND p.isolation_evidence_sha256=NEW.isolation_evidence_sha256 AND p.revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<p.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT cutover START admission invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_record_pause
BEFORE UPDATE ON issue348_uat_cutover_starts
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.created_at IS NOT NEW.created_at
 OR OLD.held_at IS NOT NULL OR NEW.held_at IS NULL
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_cutover_start_approvals p JOIN issue348_uat_binding_guard b
   ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
   JOIN continuous_cutover_operator o ON o.operation_token=p.operation_token AND o.origin='NEW' AND o.state='STARTING'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=p.operation_token AND c.state='HELD'
   WHERE p.operation_token=NEW.operation_token AND p.worker_version=NEW.worker_version
     AND p.isolation_evidence_sha256=NEW.isolation_evidence_sha256 AND p.revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<p.expires_at
     AND c.notice_stamp=NEW.notice_stamp AND c.notice_identity=NEW.notice_identity)
BEGIN SELECT RAISE(ABORT,'UAT cutover START retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_start_no_delete
BEFORE DELETE ON issue348_uat_cutover_starts
BEGIN SELECT RAISE(ABORT,'UAT cutover START retained'); END;
