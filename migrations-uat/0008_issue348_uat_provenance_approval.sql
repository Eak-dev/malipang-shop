-- Empty UAT-only grant/receipt schema. The canonical readiness barriers remain closed.
CREATE TABLE IF NOT EXISTS issue348_uat_provenance_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB))=36 AND substr(worker_version,9,1)='-'
      AND substr(worker_version,14,1)='-' AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
      AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    claim_token TEXT NOT NULL REFERENCES issue348_uat_cutover_starts(operation_token),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    report_proof_sha256 TEXT NOT NULL CHECK (length(CAST(report_proof_sha256 AS BLOB))=64 AND report_proof_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB))=64 AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version,claim_token,isolation_evidence_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_provenance_receipt (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    worker_version TEXT NOT NULL,
    claim_token TEXT NOT NULL,
    isolation_evidence_sha256 TEXT NOT NULL,
    namespace TEXT NOT NULL CHECK (length(CAST(namespace AS BLOB))=32 AND namespace NOT GLOB '*[^0-9a-f]*'),
    activated_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',activated_at) IS activated_at),
    FOREIGN KEY (worker_version,claim_token,isolation_evidence_sha256)
      REFERENCES issue348_uat_provenance_approvals (worker_version,claim_token,isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_grant_insert BEFORE INSERT ON issue348_uat_provenance_approvals
WHEN NEW.revoked_at IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM issue348_uat_binding_guard b JOIN issue348_uat_cutover_finalizations f
    ON f.claim_token=NEW.claim_token AND f.action='RELEASE'
  JOIN issue348_uat_cutover_final_approvals a ON a.worker_version=f.worker_version AND a.claim_token=f.claim_token
    AND a.action=f.action AND a.isolation_evidence_sha256=f.isolation_evidence_sha256 AND a.binding_sha256=b.binding_sha256
  JOIN continuous_cutover_operator o ON o.operation_token=f.claim_token AND o.origin='NEW' AND o.state='COMPLETE'
  JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=o.spreadsheet_id AND n.operation_token=o.operation_token AND n.state='VERIFIED'
  WHERE b.singleton=1 AND b.binding_sha256=NEW.binding_sha256 AND a.report_proof_sha256=NEW.report_proof_sha256)
 OR EXISTS(SELECT 1 FROM issue348_uat_provenance_approvals a WHERE a.rowid=NEW.rowid OR
   (a.worker_version=NEW.worker_version AND a.claim_token=NEW.claim_token AND a.isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN SELECT RAISE(ABORT,'UAT provenance approval invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_grant_revoke BEFORE UPDATE ON issue348_uat_provenance_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.claim_token IS NOT NEW.claim_token
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.report_proof_sha256 IS NOT NEW.report_proof_sha256
 OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT provenance approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_grant_no_delete BEFORE DELETE ON issue348_uat_provenance_approvals
BEGIN SELECT RAISE(ABORT,'UAT provenance approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_receipt_insert BEFORE INSERT ON issue348_uat_provenance_receipt
WHEN EXISTS(SELECT 1 FROM issue348_uat_provenance_receipt)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_provenance_approvals a
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
   JOIN continuous_cutover_operator o ON o.operation_token=a.claim_token AND o.state='COMPLETE'
   JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.spreadsheet_id=o.spreadsheet_id AND s.namespace=NEW.namespace
   JOIN serial_job_provenance_activation j ON j.singleton=1 AND j.spreadsheet_id=o.spreadsheet_id
   WHERE a.worker_version=NEW.worker_version AND a.claim_token=NEW.claim_token AND a.isolation_evidence_sha256=NEW.isolation_evidence_sha256
     AND a.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<a.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT provenance receipt invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_receipt_no_update BEFORE UPDATE ON issue348_uat_provenance_receipt
BEGIN SELECT RAISE(ABORT,'UAT provenance receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_provenance_receipt_no_delete BEFORE DELETE ON issue348_uat_provenance_receipt
BEGIN SELECT RAISE(ABORT,'UAT provenance receipt retained'); END;
