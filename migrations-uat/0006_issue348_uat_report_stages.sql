-- Grants for one exact formula manifest per UAT report phase. A recorded
-- attempt ties the canonical journal to its original, retained grant.
CREATE TABLE IF NOT EXISTS issue348_uat_report_stage_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB))=36 AND substr(worker_version,9,1)='-'
      AND substr(worker_version,14,1)='-' AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
      AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    claim_token TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('DAILY_J','REPORTS')),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(CAST(writer_sha256 AS BLOB))=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB))=64 AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    expected_manifest_sha256 TEXT NOT NULL CHECK (length(CAST(expected_manifest_sha256 AS BLOB))=64 AND expected_manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version,claim_token,stage,isolation_evidence_sha256),
    FOREIGN KEY (claim_token) REFERENCES issue348_uat_cutover_starts (operation_token)
);

CREATE TABLE IF NOT EXISTS issue348_uat_report_stages (
    claim_token TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('DAILY_J','REPORTS')),
    worker_version TEXT NOT NULL,
    isolation_evidence_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    PRIMARY KEY (claim_token,stage),
    FOREIGN KEY (worker_version,claim_token,stage,isolation_evidence_sha256)
      REFERENCES issue348_uat_report_stage_approvals (worker_version,claim_token,stage,isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_approval_insert
BEFORE INSERT ON issue348_uat_report_stage_approvals
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_binding_guard b JOIN issue348_uat_cutover_starts s
   ON s.operation_token=NEW.claim_token AND s.held_at IS NOT NULL WHERE b.singleton=1 AND b.binding_sha256=NEW.binding_sha256)
 OR EXISTS (SELECT 1 FROM issue348_uat_report_stage_approvals p WHERE p.rowid=NEW.rowid OR
   (p.worker_version=NEW.worker_version AND p.claim_token=NEW.claim_token AND p.stage=NEW.stage
    AND p.isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN SELECT RAISE(ABORT,'UAT report stage approval invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_approval_revoke
BEFORE UPDATE ON issue348_uat_report_stage_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.claim_token IS NOT NEW.claim_token
 OR OLD.stage IS NOT NEW.stage OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.expected_manifest_sha256 IS NOT NEW.expected_manifest_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT report stage approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_approval_no_delete
BEFORE DELETE ON issue348_uat_report_stage_approvals
BEGIN SELECT RAISE(ABORT,'UAT report stage approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_insert
BEFORE INSERT ON issue348_uat_report_stages
WHEN EXISTS (SELECT 1 FROM issue348_uat_report_stages s WHERE s.rowid=NEW.rowid OR (s.claim_token=NEW.claim_token AND s.stage=NEW.stage))
 OR NOT EXISTS (SELECT 1 FROM issue348_uat_report_stage_approvals p JOIN issue348_uat_binding_guard b
   ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
   JOIN continuous_cutover_operator o ON o.operation_token=p.claim_token AND o.origin='NEW' AND o.state=p.stage
   JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
   JOIN issue348_uat_cutover_starts s ON s.operation_token=o.operation_token AND s.held_at IS NOT NULL
     AND s.notice_stamp=c.notice_stamp AND s.notice_identity=c.notice_identity
   WHERE p.claim_token=NEW.claim_token AND p.stage=NEW.stage AND p.worker_version=NEW.worker_version
     AND p.isolation_evidence_sha256=NEW.isolation_evidence_sha256 AND p.revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<p.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT report stage admission invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_no_update
BEFORE UPDATE ON issue348_uat_report_stages
BEGIN SELECT RAISE(ABORT,'UAT report stage admission retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_report_stage_no_delete
BEFORE DELETE ON issue348_uat_report_stages
BEGIN SELECT RAISE(ABORT,'UAT report stage admission retained'); END;
