-- Approval to adopt only the prepared VIEWS stage, under the inspected
-- workbook claim. This grants no Sheets writes or subsequent cutover stage.
CREATE TABLE IF NOT EXISTS issue348_uat_view_approvals (
    worker_version TEXT NOT NULL CHECK (length(CAST(worker_version AS BLOB))=36 AND substr(worker_version,9,1)='-'
        AND substr(worker_version,14,1)='-' AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
        AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    claim_token TEXT NOT NULL CHECK (length(CAST(claim_token AS BLOB))=36 AND substr(claim_token,9,1)='-'
        AND substr(claim_token,14,1)='-' AND substr(claim_token,19,1)='-' AND substr(claim_token,24,1)='-'
        AND length(replace(claim_token,'-',''))=32 AND replace(claim_token,'-','') NOT GLOB '*[^0-9a-f]*'),
    binding_sha256 TEXT NOT NULL CHECK (length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(CAST(writer_sha256 AS BLOB))=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_evidence_sha256 TEXT NOT NULL CHECK (length(CAST(isolation_evidence_sha256 AS BLOB))=64
        AND isolation_evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
    expected_manifest_sha256 TEXT NOT NULL CHECK (length(CAST(expected_manifest_sha256 AS BLOB))=64
        AND expected_manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (worker_version,claim_token,isolation_evidence_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_view_approval_insert
BEFORE INSERT ON issue348_uat_view_approvals
WHEN NEW.revoked_at IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM issue348_uat_binding_guard WHERE singleton=1 AND binding_sha256=NEW.binding_sha256)
  OR NOT EXISTS (SELECT 1 FROM continuous_cutover_operator o JOIN stable_workbook_claims c
      ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token
      WHERE o.operation_token=NEW.claim_token AND o.state='HELD' AND o.origin='NEW' AND c.state='HELD'
        AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL)
  OR EXISTS (SELECT 1 FROM issue348_uat_view_approvals WHERE rowid=NEW.rowid OR
      (worker_version=NEW.worker_version AND claim_token=NEW.claim_token AND isolation_evidence_sha256=NEW.isolation_evidence_sha256))
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS approval invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_view_approval_revoke
BEFORE UPDATE ON issue348_uat_view_approvals
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.claim_token IS NOT NEW.claim_token
  OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
  OR OLD.isolation_evidence_sha256 IS NOT NEW.isolation_evidence_sha256 OR OLD.expected_manifest_sha256 IS NOT NEW.expected_manifest_sha256
  OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS approval retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_view_approval_no_delete
BEFORE DELETE ON issue348_uat_view_approvals
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS approval retained');
END;

-- The adoption decision and the original approval must remain recoverable
-- after the current Worker or its grant is replaced.
CREATE TRIGGER IF NOT EXISTS issue348_uat_views_audit_insert
BEFORE INSERT ON admin_audit
WHEN EXISTS (SELECT 1 FROM admin_audit a WHERE a.action='ISSUE348_UAT_ADOPT_VIEWS'
     AND (a.id=NEW.id OR a.rowid=NEW.rowid OR (NEW.action=a.action AND NEW.entity_key=a.entity_key)))
  OR (NEW.action='ISSUE348_UAT_ADOPT_VIEWS' AND (
    NEW.before_json IS NOT NULL OR NEW.after_json IS NULL OR NOT json_valid(NEW.after_json)
    OR EXISTS (SELECT 1 FROM admin_audit a WHERE a.id=NEW.id OR a.rowid=NEW.rowid)
    OR NOT EXISTS (SELECT 1 FROM issue348_uat_view_approvals p JOIN issue348_uat_binding_guard b
       ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
      JOIN continuous_cutover_operator o ON o.operation_token=p.claim_token AND o.state='VIEWS' AND o.origin='NEW'
      JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
      JOIN continuous_report_cutover_attempts a ON a.spreadsheet_id=o.spreadsheet_id AND a.operation_token=o.operation_token
      WHERE a.stage='VIEWS' AND a.state='VERIFIED' AND a.cell_count=4 AND p.claim_token=NEW.entity_key
       AND p.worker_version=json_extract(NEW.after_json,'$.workerVersion')
       AND p.binding_sha256=json_extract(NEW.after_json,'$.bindingSha256')
       AND p.writer_sha256=json_extract(NEW.after_json,'$.writerSha256')
       AND p.isolation_evidence_sha256=json_extract(NEW.after_json,'$.isolationEvidenceSha256')
       AND p.expected_manifest_sha256=json_extract(NEW.after_json,'$.manifestSha256')
       AND p.expected_manifest_sha256=a.manifest_digest AND p.revoked_at IS NULL
       AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<p.expires_at)))
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS audit invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_views_audit_no_update
BEFORE UPDATE ON admin_audit
WHEN OLD.action='ISSUE348_UAT_ADOPT_VIEWS' OR NEW.action='ISSUE348_UAT_ADOPT_VIEWS'
  OR EXISTS (SELECT 1 FROM admin_audit a WHERE a.action='ISSUE348_UAT_ADOPT_VIEWS'
      AND (a.id=NEW.id OR a.rowid=NEW.rowid))
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS audit retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_views_audit_no_delete
BEFORE DELETE ON admin_audit
WHEN OLD.action='ISSUE348_UAT_ADOPT_VIEWS'
BEGIN
    SELECT RAISE(ABORT,'UAT VIEWS audit retained');
END;
