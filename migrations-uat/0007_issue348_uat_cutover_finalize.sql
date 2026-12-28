-- Distinct UAT grants for activation in D1 and release of the claimed notice.
-- The grant pins the version, binding, claim, principal and report chain.
CREATE TABLE IF NOT EXISTS issue348_uat_cutover_final_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB))=36 AND substr(worker_version,9,1)='-'
      AND substr(worker_version,14,1)='-' AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
      AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    claim_token TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('ACTIVATE','RELEASE')),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(CAST(writer_sha256 AS BLOB))=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB))=64 AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    report_proof_sha256 TEXT NOT NULL CHECK (length(CAST(report_proof_sha256 AS BLOB))=64 AND report_proof_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version,claim_token,action,isolation_evidence_sha256),
    FOREIGN KEY (claim_token) REFERENCES issue348_uat_cutover_starts (operation_token)
);

CREATE TABLE IF NOT EXISTS issue348_uat_cutover_finalizations (
    claim_token TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('ACTIVATE','RELEASE')),
    worker_version TEXT NOT NULL,
    isolation_evidence_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    PRIMARY KEY (claim_token,action),
    FOREIGN KEY (worker_version,claim_token,action,isolation_evidence_sha256)
      REFERENCES issue348_uat_cutover_final_approvals (worker_version,claim_token,action,isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_final_grant_insert
BEFORE INSERT ON issue348_uat_cutover_final_approvals
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_binding_guard b JOIN issue348_uat_cutover_starts s
    ON s.operation_token=NEW.claim_token AND s.held_at IS NOT NULL WHERE b.singleton=1 AND b.binding_sha256=NEW.binding_sha256)
 OR EXISTS (SELECT 1 FROM issue348_uat_cutover_final_approvals a WHERE a.rowid=NEW.rowid OR
    (a.worker_version=NEW.worker_version AND a.claim_token=NEW.claim_token AND a.action=NEW.action
     AND a.isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN SELECT RAISE(ABORT,'UAT cutover final approval invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_final_grant_revoke
BEFORE UPDATE ON issue348_uat_cutover_final_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.claim_token IS NOT NEW.claim_token
 OR OLD.action IS NOT NEW.action OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.report_proof_sha256 IS NOT NEW.report_proof_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT cutover final approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_final_grant_no_delete
BEFORE DELETE ON issue348_uat_cutover_final_approvals
BEGIN SELECT RAISE(ABORT,'UAT cutover final approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_finalization_insert
BEFORE INSERT ON issue348_uat_cutover_finalizations
WHEN EXISTS (SELECT 1 FROM issue348_uat_cutover_finalizations f WHERE f.rowid=NEW.rowid OR (f.claim_token=NEW.claim_token AND f.action=NEW.action))
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_cutover_final_approvals a JOIN issue348_uat_binding_guard b
   ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
   JOIN continuous_cutover_operator o ON o.operation_token=a.claim_token AND o.origin='NEW'
     AND o.state=CASE a.action WHEN 'ACTIVATE' THEN 'ACTIVATING' ELSE 'RELEASING' END
   JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
   JOIN issue348_uat_cutover_starts s ON s.operation_token=o.operation_token AND s.held_at IS NOT NULL
     AND s.notice_stamp=c.notice_stamp AND s.notice_identity=c.notice_identity
   WHERE a.claim_token=NEW.claim_token AND a.action=NEW.action AND a.worker_version=NEW.worker_version
     AND a.isolation_evidence_sha256=NEW.isolation_evidence_sha256 AND a.revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<a.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT cutover finalization invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_finalization_no_update
BEFORE UPDATE ON issue348_uat_cutover_finalizations
BEGIN SELECT RAISE(ABORT,'UAT cutover finalization retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_cutover_finalization_no_delete
BEFORE DELETE ON issue348_uat_cutover_finalizations
BEGIN SELECT RAISE(ABORT,'UAT cutover finalization retained'); END;
