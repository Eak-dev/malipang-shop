-- #348 pre-OPEN settlement of an existing natural-A DAILY. An empty grant table
-- authorizes nothing. A grant is inserted by the protected Production workflow;
-- the Worker only reads it.
CREATE TABLE IF NOT EXISTS issue348_round_origin_grants (
    grant_id TEXT PRIMARY KEY CHECK (length(grant_id)=36),
    spreadsheet_id TEXT NOT NULL CHECK (length(spreadsheet_id)>0),
    worker_version TEXT NOT NULL CHECK (length(worker_version)=36),
    writer_sha256 TEXT NOT NULL CHECK (length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    external_fence_sha256 TEXT NOT NULL CHECK (length(external_fence_sha256)=64 AND external_fence_sha256 NOT GLOB '*[^0-9a-f]*'),
    notice_sheet_id INTEGER NOT NULL,
    daily_sheet_id INTEGER NOT NULL,
    daily_sheet_name TEXT NOT NULL,
    fingerprint TEXT NOT NULL CHECK (length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
    job_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    source_revision INTEGER NOT NULL CHECK (source_revision>=0),
    source_digest TEXT NOT NULL CHECK (length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
    preimage_digest TEXT NOT NULL CHECK (length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_grant_insert
BEFORE INSERT ON issue348_round_origin_grants
WHEN NEW.revoked_at IS NOT NULL
  OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day')
  OR EXISTS (SELECT 1 FROM issue348_round_origin_grants WHERE grant_id=NEW.grant_id OR rowid=NEW.rowid)
BEGIN
    SELECT RAISE(ABORT, 'round origin grant invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_grant_revoke
BEFORE UPDATE ON issue348_round_origin_grants
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR json_array(OLD.rowid,OLD.grant_id,OLD.spreadsheet_id,OLD.worker_version,OLD.writer_sha256,OLD.external_fence_sha256,
       OLD.notice_sheet_id,OLD.daily_sheet_id,OLD.daily_sheet_name,OLD.fingerprint,OLD.job_id,OLD.expense_id,
       OLD.source_revision,OLD.source_digest,OLD.preimage_digest,OLD.expires_at)
     IS NOT json_array(NEW.rowid,NEW.grant_id,NEW.spreadsheet_id,NEW.worker_version,NEW.writer_sha256,NEW.external_fence_sha256,
       NEW.notice_sheet_id,NEW.daily_sheet_id,NEW.daily_sheet_name,NEW.fingerprint,NEW.job_id,NEW.expense_id,
       NEW.source_revision,NEW.source_digest,NEW.preimage_digest,NEW.expires_at)
BEGIN
    SELECT RAISE(ABORT, 'round origin grant retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_grant_no_delete
BEFORE DELETE ON issue348_round_origin_grants
BEGIN
    SELECT RAISE(ABORT, 'round origin grant retained');
END;

CREATE TABLE IF NOT EXISTS issue348_round_origin_receipts (
    grant_id TEXT PRIMARY KEY REFERENCES issue348_round_origin_grants(grant_id),
    spreadsheet_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    job_id TEXT NOT NULL,
    expense_id TEXT NOT NULL,
    claim_token TEXT NOT NULL,
    source_revision INTEGER NOT NULL,
    source_digest TEXT NOT NULL,
    preimage_digest TEXT NOT NULL,
    external_fence_sha256 TEXT NOT NULL,
    worker_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (spreadsheet_id, fingerprint),
    UNIQUE (spreadsheet_id, claim_token)
);

-- Inserting the receipt consumes the exact, still-held IN_FLIGHT projection.
-- A standalone receipt cannot claim a prior VERIFIED projection or preimage.
CREATE TRIGGER IF NOT EXISTS issue348_round_origin_receipt_insert
BEFORE INSERT ON issue348_round_origin_receipts
WHEN NEW.created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS (SELECT 1 FROM issue348_round_origin_receipts WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id
      OR (spreadsheet_id=NEW.spreadsheet_id AND (fingerprint=NEW.fingerprint OR claim_token=NEW.claim_token)))
  OR NOT EXISTS (SELECT 1 FROM issue348_round_origin_grants g
      JOIN stable_projection_writes w ON w.spreadsheet_id=g.spreadsheet_id AND w.entity_type='EXPENSE'
        AND w.entity_id=g.expense_id AND w.projection='DAILY' AND w.state='IN_FLIGHT'
        AND w.operation_token=NEW.claim_token AND w.source_version=1 AND w.source_digest=g.source_digest
        AND w.sheet_id=g.daily_sheet_id AND w.sheet_name=g.daily_sheet_name
      JOIN stable_workbook_claims c ON c.spreadsheet_id=w.spreadsheet_id AND c.operation_token=w.operation_token
        AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'
        AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL
      JOIN sync_jobs j ON j.job_id=g.job_id AND j.entity_type='EXPENSE' AND j.entity_key=w.entity_id
        AND j.entity_version=w.source_version AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
        AND j.attempt_count=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
      JOIN failed_jobs f ON f.queue_name='malipang-jobs' AND f.trace_id=j.trace_id
        AND f.job_key='EXPENSE:'||j.entity_key||':'||j.entity_version AND f.status='OPEN'
        AND f.error='Error: STABLE_JOB_HOLD_UNCERTAIN' AND f.attempt_count=1 AND f.resolved_at IS NULL
        AND julianday(j.updated_at)>=julianday(c.updated_at) AND julianday(f.created_at)>=julianday(j.updated_at)
        AND (julianday(f.created_at)-julianday(j.updated_at))*86400.0<2 AND f.updated_at=f.created_at
      JOIN expense_events src ON src.expense_id=j.entity_key AND src.version=j.entity_version AND src.status='CONFIRMED'
      JOIN stable_source_revision r ON r.singleton=1 AND r.revision=g.source_revision
      JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=g.spreadsheet_id AND post.expense_id=j.entity_key
      JOIN continuous_daily_cutovers k ON k.spreadsheet_id=g.spreadsheet_id AND k.state='ACTIVE'
        AND k.legacy_sheet_id=g.notice_sheet_id AND k.continuous_sheet_id=g.daily_sheet_id
        AND k.continuous_sheet_name=g.daily_sheet_name
      JOIN continuous_daily_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id
        AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name AND e.source_version=w.source_version
        AND e.source_digest=w.source_digest AND e.operation_token=w.operation_token
      JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=e.spreadsheet_id AND m.sheet_id=e.sheet_id
        AND m.entity_id=e.entity_id AND m.source_version=e.source_version AND m.operation_token=e.operation_token
        AND m.marker=e.marker
      WHERE g.grant_id=NEW.grant_id AND g.revoked_at IS NULL AND g.expires_at>NEW.created_at
        AND g.spreadsheet_id=NEW.spreadsheet_id AND g.fingerprint=NEW.fingerprint AND g.job_id=NEW.job_id
        AND g.expense_id=NEW.expense_id AND g.source_revision=NEW.source_revision AND g.source_digest=NEW.source_digest
        AND g.preimage_digest=NEW.preimage_digest AND g.external_fence_sha256=NEW.external_fence_sha256
        AND g.worker_version=NEW.worker_version
        AND (SELECT count(*) FROM failed_jobs f2 WHERE f2.status='OPEN'
          AND substr(f2.job_key,1,length('EXPENSE:'||j.entity_key||':'))='EXPENSE:'||j.entity_key||':')=1
        AND EXISTS(SELECT 1 FROM sync_alert_incidents a WHERE a.kind='JOB' AND a.source_id=j.job_id
          AND a.category='REVIEW' AND a.state='OPEN' AND a.opened_at=j.updated_at)
        AND NOT EXISTS(SELECT 1 FROM sync_jobs newer WHERE newer.entity_type='EXPENSE'
          AND newer.entity_key=j.entity_key AND newer.entity_version<>j.entity_version)
        AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=j.entity_key
          OR substr(i.entity_key,1,length(j.entity_key)+1)=j.entity_key||'|')
        AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs ep ON ep.epoch_id=o.epoch_id
          WHERE ep.spreadsheet_id=c.spreadsheet_id AND o.state='ADMITTED'))
  OR (SELECT count(*) FROM stable_workbook_claims)<>1
  OR EXISTS (SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  OR EXISTS (SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  OR EXISTS (SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  OR EXISTS (SELECT 1 FROM stable_expense_projection_preimages p WHERE p.spreadsheet_id=NEW.spreadsheet_id
       AND p.entity_type='EXPENSE' AND p.entity_id=NEW.expense_id AND p.projection='DAILY')
  OR EXISTS (SELECT 1 FROM admin_audit a WHERE a.entity_key=NEW.expense_id AND a.action='ISSUE296_HISTORICAL_DAILY_SETTLED')
  OR EXISTS (SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
BEGIN
    SELECT RAISE(ABORT, 'round origin receipt invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_receipt_apply
AFTER INSERT ON issue348_round_origin_receipts
BEGIN
    UPDATE stable_projection_writes SET state='VERIFIED',updated_at=NEW.created_at
    WHERE spreadsheet_id=NEW.spreadsheet_id AND entity_type='EXPENSE' AND entity_id=NEW.expense_id
      AND projection='DAILY' AND source_version=1 AND source_digest=NEW.source_digest
      AND operation_token=NEW.claim_token AND state='IN_FLIGHT';
    SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT, 'round origin transition missing') END;

    INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,
        sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at)
      SELECT w.spreadsheet_id,w.entity_type,w.entity_id,w.projection,w.sheet_id,w.sheet_name,w.source_version,
        w.source_digest,e.before_columns,NEW.preimage_digest,NEW.created_at
      FROM stable_projection_writes w JOIN continuous_daily_write_evidence e
        ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name
        AND e.source_version=w.source_version AND e.source_digest=w.source_digest AND e.operation_token=w.operation_token
      WHERE w.spreadsheet_id=NEW.spreadsheet_id AND w.entity_type='EXPENSE' AND w.entity_id=NEW.expense_id
        AND w.projection='DAILY' AND w.operation_token=NEW.claim_token AND w.state='VERIFIED';
    SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT, 'round origin preimage missing') END;
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_receipt_no_update
BEFORE UPDATE ON issue348_round_origin_receipts
BEGIN
    SELECT RAISE(ABORT, 'round origin receipt retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_origin_receipt_no_delete
BEFORE DELETE ON issue348_round_origin_receipts
BEGIN
    SELECT RAISE(ABORT, 'round origin receipt retained');
END;
