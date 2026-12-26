-- An independently authorized positive readback of the already spent C DAILY request.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_daily_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_dispatches(round_id),
  adoption_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(adoption_digest),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(lease_token),
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(c_claim_token),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB '*[^a-f0-9]*'),
  dispatch_token TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_daily_proofs (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_dispatches(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_proof_grants(grant_digest),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  journal_rowid INTEGER NOT NULL CHECK(journal_rowid>0),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_daily_proof_scope AS
SELECT a.* FROM serial_pilot_release_c_daily_spent a
JOIN serial_pilot_rounds r ON r.round_id=a.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes sc ON sc.round_id=a.round_id AND sc.spreadsheet_id=a.spreadsheet_id
  AND sc.fingerprint=a.incident_fingerprint AND sc.source_revision=a.c_source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=a.c_source_revision
JOIN stable_sync_cutover cut ON cut.singleton=1 AND cut.state='ACTIVE'
JOIN continuous_daily_cutovers w ON w.spreadsheet_id=a.spreadsheet_id AND w.state='ACTIVE'
  AND w.legacy_sheet_id=a.notice_sheet_id AND w.legacy_sheet_name=a.notice_sheet_name
  AND w.continuous_sheet_id=a.daily_sheet_id AND w.continuous_sheet_name=a.daily_sheet_name
  AND w.raw_sheet_id=a.raw_sheet_id AND w.raw_sheet_name=a.raw_sheet_name
  AND w.detail_sheet_id=a.detail_sheet_id AND w.detail_sheet_name=a.detail_sheet_name
JOIN expense_events source ON source.expense_id=a.c_expense_id AND source.version=1 AND source.status='CONFIRMED'
  AND date(source.transaction_date,'+0 days')=source.transaction_date AND substr(source.transaction_date,1,7)=a.posting_month
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id AND e.target_type='EXPENSE'
  AND e.target_key=a.c_expense_id AND e.target_version=1 AND e.state='ARMED'
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=1 AND j.updated_at=a.adopted_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state='HELD'
  AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.updated_at=a.adopted_at
  AND c.notice_stamp=a.c_pause_stamp AND c.notice_identity=a.origin_notice_identity
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state='ADMITTED'
  AND o.verified_at IS NULL AND o.admitted_at=a.adopted_at
JOIN stable_sheet_pacing p ON p.spreadsheet_id=a.spreadsheet_id AND p.last_admission_ms=a.pacing_admitted_ms
  AND p.window_minute=a.pacing_admitted_ms/60000 AND p.reserved_units=52 AND p.total_admissions=a.pacing_total_admissions
WHERE a.journal_state='IN_FLIGHT' AND a.journal_updated_at=a.prepared_at
  AND a.posting_month=strftime('%Y-%m','now','+7 hours')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=a.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||a.c_expense_id||':1','EXPENSE:'||a.c_expense_id||':2'))
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=a.c_expense_id AND q.spreadsheet_id=a.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>a.journal_rowid AND (q.operation_token=a.c_claim_token OR
    (q.entity_type='EXPENSE' AND (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>a.marker_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>a.evidence_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE' AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=a.c_expense_id OR substr(q.entity_key,1,length(a.c_expense_id)+1)=a.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=a.c_claim_token OR
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=a.c_expense_id
    OR (q.spreadsheet_id=a.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=a.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_daily_proof_authority AS
SELECT a.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence
FROM serial_pilot_release_c_daily_proof_scope a
JOIN serial_pilot_release_c_daily_proof_grants g ON g.round_id=a.round_id AND g.adoption_digest=a.adoption_digest
  AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token AND g.c_source_revision=a.c_source_revision
  AND g.c_source_digest=a.c_source_digest AND g.dispatch_token=a.dispatch_token AND g.request_digest=a.request_digest
  AND a.started_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_grants other
    WHERE other.round_id=g.round_id AND other.grant_digest<>g.grant_digest
      AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_daily_proof_positive AS
SELECT a.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence,q.preimage_digest,q.proof_digest,q.verified_at
FROM serial_pilot_release_c_daily_spent a
JOIN serial_pilot_release_c_daily_proofs q ON q.round_id=a.round_id AND q.dispatch_token=a.dispatch_token
  AND q.request_digest=a.request_digest AND q.journal_rowid=a.journal_rowid
JOIN serial_pilot_release_c_daily_proof_grants g ON g.grant_digest=q.grant_digest AND g.round_id=a.round_id
  AND g.adoption_digest=a.adoption_digest AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token
  AND g.c_source_revision=a.c_source_revision AND g.c_source_digest=a.c_source_digest AND g.dispatch_token=a.dispatch_token
  AND g.request_digest=a.request_digest AND a.started_at<=g.approved_at AND g.approved_at<=q.verified_at AND q.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR q.verified_at<=g.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=a.spreadsheet_id AND i.entity_type='EXPENSE'
  AND i.entity_id=a.c_expense_id AND i.projection='DAILY' AND i.sheet_id=a.daily_sheet_id AND i.sheet_name=a.daily_sheet_name
  AND i.source_version=1 AND i.source_digest=a.c_source_digest AND i.preimage_width=a.before_columns
  AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE a.journal_state='VERIFIED' AND a.journal_updated_at=q.verified_at;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_c_daily_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_scope a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest
   AND a.lease_token=NEW.lease_token AND a.c_claim_token=NEW.c_claim_token AND a.c_source_revision=NEW.c_source_revision
   AND a.c_source_digest=NEW.c_source_digest AND a.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest
   AND a.started_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,'release C DAILY proof grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_c_daily_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.adoption_digest<>NEW.adoption_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_source_revision<>NEW.c_source_revision
 OR OLD.c_source_digest<>NEW.c_source_digest OR OLD.dispatch_token<>NEW.dispatch_token OR OLD.request_digest<>NEW.request_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C DAILY proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_proof_grants
BEGIN SELECT RAISE(ABORT,'release C DAILY proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_guard
BEFORE INSERT ON serial_pilot_release_c_daily_proofs
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id
   OR q.grant_digest=NEW.grant_digest OR q.dispatch_token=NEW.dispatch_token OR q.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_authority a WHERE a.round_id=NEW.round_id
   AND a.proof_grant_digest=NEW.grant_digest AND a.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest
   AND a.journal_rowid=NEW.journal_rowid)
BEGIN SELECT RAISE(ABORT,'release C DAILY proof unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_apply
AFTER INSERT ON serial_pilot_release_c_daily_proofs
BEGIN
  UPDATE stable_projection_writes SET state='VERIFIED',updated_at=NEW.verified_at
    WHERE rowid=NEW.journal_rowid AND state='IN_FLIGHT';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DAILY proof journal unapplied') END;
  INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
    source_version,source_digest,preimage_width,preimage_digest,created_at)
    SELECT j.spreadsheet_id,j.entity_type,j.entity_id,j.projection,j.sheet_id,j.sheet_name,j.source_version,j.source_digest,
      d.before_columns,NEW.preimage_digest,NEW.verified_at
    FROM stable_projection_writes j JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=NEW.round_id
      AND d.c_claim_token=j.operation_token AND d.c_source_digest=j.source_digest
    WHERE j.rowid=NEW.journal_rowid AND j.state='VERIFIED' AND j.updated_at=NEW.verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DAILY proof preimage unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_proofs
BEGIN SELECT RAISE(ABORT,'release C DAILY proof immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_daily_proof_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_proofs
BEGIN SELECT RAISE(ABORT,'release C DAILY proof retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_daily_projection_update;
CREATE TRIGGER serial_pilot_release_c_daily_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations a
  WHERE a.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR (OLD.entity_type='EXPENSE' AND (OLD.entity_id=a.c_expense_id OR substr(OLD.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|'))
    OR (NEW.entity_type='EXPENSE' AND (NEW.entity_id=a.c_expense_id OR substr(NEW.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|')))
 AND NOT (NEW.rowid=OLD.rowid AND OLD.entity_type='EXPENSE' AND OLD.projection='DAILY' AND OLD.source_version=1
   AND OLD.state='IN_FLIGHT' AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q
     JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=q.round_id AND s.dispatch_token=q.dispatch_token AND s.request_digest=q.request_digest
     JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
       AND d.request_digest=s.request_digest AND d.prepared_at=OLD.updated_at AND d.c_source_digest=OLD.source_digest
     JOIN serial_pilot_release_c_after_b_reservations a ON a.round_id=d.round_id AND a.c_claim_token=d.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
       AND b.daily_sheet_id=OLD.sheet_id
     WHERE q.journal_rowid=OLD.rowid AND q.verified_at=NEW.updated_at
       AND a.c_expense_id=OLD.entity_id AND a.c_claim_token=OLD.operation_token
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=OLD.spreadsheet_id
         AND i.entity_type=OLD.entity_type AND i.entity_id=OLD.entity_id AND i.projection=OLD.projection)))
BEGIN SELECT RAISE(ABORT,'release C projection journal fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_daily_catalogue;
CREATE VIEW serial_pilot_release_c_daily_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_daily_grants','serial_pilot_release_c_daily_grants',
  'CREATE TABLE serial_pilot_release_c_daily_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(round_id),
  adoption_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(adoption_digest),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(lease_token),
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(c_claim_token),
  c_source_revision INTEGER NOT NULL,
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_daily_preparations','serial_pilot_release_c_daily_preparations',
  'CREATE TABLE serial_pilot_release_c_daily_preparations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_adoptions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  adoption_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_adoptions(adoption_digest),
  lease_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_adoptions(lease_token),
  c_claim_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_adoptions(c_claim_token),
  c_source_revision INTEGER NOT NULL,
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  marker TEXT NOT NULL UNIQUE CHECK(length(marker)=39 AND substr(marker,1,7)=''INSERT_'' AND substr(marker,8) NOT GLOB ''*[^a-f0-9]*''),
  target_row INTEGER NOT NULL CHECK(target_row>=5 AND target_row<=before_rows),
  before_rows INTEGER NOT NULL CHECK(before_rows>=5 AND before_rows<5000),
  before_columns INTEGER NOT NULL CHECK(before_columns BETWEEN 29 AND 100),
  blank_tail INTEGER NOT NULL CHECK(blank_tail IN (0,1)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=25000 AND json_valid(request_body)
    AND json_type(request_body,''$.requests'') IS ''array'' AND json_array_length(request_body,''$.requests'')=2+blank_tail),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_daily_dispatches','serial_pilot_release_c_daily_dispatches',
  'CREATE TABLE serial_pilot_release_c_daily_dispatches (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_preparations(round_id),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_daily_scope','serial_pilot_release_c_daily_scope',
  'CREATE VIEW serial_pilot_release_c_daily_scope AS
SELECT a.* FROM serial_pilot_release_c_after_b_adoption_initial a
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes c WHERE c.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements c WHERE c.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results c WHERE c.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=a.c_expense_id AND q.entity_version<>1)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=a.c_expense_id AND q.spreadsheet_id=a.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.entity_type=''EXPENSE'' AND
    (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=a.c_expense_id OR substr(q.entity_key,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=a.c_claim_token OR
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=a.c_expense_id
    OR (q.spreadsheet_id=a.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=a.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_daily_authority','serial_pilot_release_c_daily_authority',
  'CREATE VIEW serial_pilot_release_c_daily_authority AS
SELECT a.*,g.grant_digest AS daily_grant_digest,g.worker_version AS daily_worker,
  g.writer_digest AS daily_writer,g.external_fence_digest AS daily_fence
FROM serial_pilot_release_c_daily_scope a
JOIN serial_pilot_release_c_daily_grants g ON g.round_id=a.round_id AND g.adoption_digest=a.adoption_digest
  AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token AND g.c_source_revision=a.c_source_revision
  AND g.c_source_digest=a.c_source_digest AND a.adopted_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_grants other WHERE (other.round_id=g.round_id OR other.c_claim_token=g.c_claim_token)
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_daily_retained','serial_pilot_release_c_daily_retained',
  'CREATE VIEW serial_pilot_release_c_daily_retained AS
SELECT a.*,d.prepare_token,d.marker,d.target_row,d.before_rows,d.before_columns,d.blank_tail,d.before_digest,d.payload_digest,
  d.request_body,d.request_digest,d.prepared_at,g.grant_digest AS daily_grant_digest,g.worker_version AS daily_worker,
  g.writer_digest AS daily_writer,g.external_fence_digest AS daily_fence,g.expires_at AS daily_expires_at,g.revoked_at AS daily_revoked_at,
  m.rowid AS marker_rowid,w.rowid AS evidence_rowid,j.rowid AS journal_rowid,j.state AS journal_state,j.updated_at AS journal_updated_at
FROM serial_pilot_release_c_after_b_adoption_lineage a
JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=a.round_id AND d.adoption_digest=a.adoption_digest AND d.lease_token=a.lease_token
  AND d.c_claim_token=a.c_claim_token AND d.c_source_revision=a.c_source_revision AND d.c_source_digest=a.c_source_digest
JOIN serial_pilot_release_c_daily_grants g ON g.grant_digest=d.grant_digest AND g.round_id=a.round_id AND g.adoption_digest=a.adoption_digest
  AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token AND g.c_source_revision=a.c_source_revision AND g.c_source_digest=a.c_source_digest
  AND a.adopted_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id AND m.marker=d.marker
  AND m.entity_id=a.c_expense_id AND m.source_version=1 AND m.operation_token=a.c_claim_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=a.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=a.c_expense_id
  AND j.projection=''DAILY'' AND j.sheet_id=a.daily_sheet_id AND j.sheet_name=a.daily_sheet_name AND j.source_version=1
  AND j.source_digest=a.c_source_digest AND j.operation_token=a.c_claim_token
JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=a.spreadsheet_id AND w.entity_id=a.c_expense_id
  AND w.sheet_id=a.daily_sheet_id AND w.sheet_name=a.daily_sheet_name AND w.source_version=1
  AND w.source_digest=a.c_source_digest AND w.operation_token=a.c_claim_token AND w.marker=d.marker
  AND w.target_row=d.target_row AND w.before_rows=d.before_rows AND w.before_columns=d.before_columns
  AND w.before_digest=d.before_digest AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at'),
 ('view','serial_pilot_release_c_daily_spent','serial_pilot_release_c_daily_spent',
  'CREATE VIEW serial_pilot_release_c_daily_spent AS
SELECT d.*,s.dispatch_token,s.started_at FROM serial_pilot_release_c_daily_retained d
JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token AND s.request_digest=d.request_digest
  AND d.prepared_at<=s.started_at AND s.started_at<d.daily_expires_at AND s.started_at<d.lease_until
  AND (d.daily_revoked_at IS NULL OR s.started_at<=d.daily_revoked_at)'),
 ('trigger','serial_pilot_release_c_daily_grant_guard','serial_pilot_release_c_daily_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_grant_guard
BEFORE INSERT ON serial_pilot_release_c_daily_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_scope a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest
   AND a.lease_token=NEW.lease_token AND a.c_claim_token=NEW.c_claim_token AND a.c_source_revision=NEW.c_source_revision
   AND a.c_source_digest=NEW.c_source_digest AND a.adopted_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d WHERE d.round_id=a.round_id))
BEGIN SELECT RAISE(ABORT,''release C DAILY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_grant_update','serial_pilot_release_c_daily_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_grant_update
BEFORE UPDATE ON serial_pilot_release_c_daily_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.adoption_digest<>NEW.adoption_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_source_revision<>NEW.c_source_revision
 OR OLD.c_source_digest<>NEW.c_source_digest OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DAILY grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_grant_no_delete','serial_pilot_release_c_daily_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_grants
BEGIN SELECT RAISE(ABORT,''release C DAILY grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_prepare_guard','serial_pilot_release_c_daily_preparations',
  'CREATE TRIGGER serial_pilot_release_c_daily_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_daily_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d WHERE d.rowid=NEW.rowid OR d.round_id=NEW.round_id
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.adoption_digest=NEW.adoption_digest
   OR d.lease_token=NEW.lease_token OR d.c_claim_token=NEW.c_claim_token OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_authority a WHERE a.round_id=NEW.round_id AND a.daily_grant_digest=NEW.grant_digest
   AND a.adoption_digest=NEW.adoption_digest AND a.lease_token=NEW.lease_token AND a.c_claim_token=NEW.c_claim_token
   AND a.c_source_revision=NEW.c_source_revision AND a.c_source_digest=NEW.c_source_digest
   AND (NEW.blank_tail=0 OR json_extract(NEW.request_body,''$.requests[0].appendDimension'')=
     json_object(''sheetId'',a.daily_sheet_id,''dimension'',''ROWS'',''length'',1))
   AND json_extract(NEW.request_body,''$.requests[''||NEW.blank_tail||''].insertRange.range'')=
     json_object(''sheetId'',a.daily_sheet_id,''startRowIndex'',NEW.target_row-1,''endRowIndex'',NEW.target_row,''startColumnIndex'',0,''endColumnIndex'',25)
   AND json_extract(NEW.request_body,''$.requests[''||NEW.blank_tail||''].insertRange.shiftDimension'')=''ROWS''
   AND json_extract(NEW.request_body,''$.requests[''||(NEW.blank_tail+1)||''].updateCells.start'')=
     json_object(''sheetId'',a.daily_sheet_id,''rowIndex'',NEW.target_row-1,''columnIndex'',0)
   AND json_extract(NEW.request_body,''$.requests[''||(NEW.blank_tail+1)||''].updateCells.fields'')=''userEnteredValue,userEnteredFormat.numberFormat''
   AND json_array_length(NEW.request_body,''$.requests[''||(NEW.blank_tail+1)||''].updateCells.rows'')=1
   AND json_array_length(NEW.request_body,''$.requests[''||(NEW.blank_tail+1)||''].updateCells.rows[0].values'')=25
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.operation_token=a.c_claim_token OR
     (q.entity_type=''EXPENSE'' AND (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')))
   AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id)
   AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
BEGIN SELECT RAISE(ABORT,''release C DAILY preparation fenced''); END'),
 ('trigger','serial_pilot_release_c_daily_prepare_apply','serial_pilot_release_c_daily_preparations',
  'CREATE TRIGGER serial_pilot_release_c_daily_prepare_apply
AFTER INSERT ON serial_pilot_release_c_daily_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    SELECT a.spreadsheet_id,a.daily_sheet_id,NEW.marker,a.c_expense_id,1,a.c_claim_token,NEW.prepared_at
    FROM serial_pilot_release_c_after_b_adoption_lineage a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    SELECT a.spreadsheet_id,''EXPENSE'',a.c_expense_id,''DAILY'',a.daily_sheet_id,a.daily_sheet_name,1,
      a.c_source_digest,a.c_claim_token,''IN_FLIGHT'',NEW.prepared_at
    FROM serial_pilot_release_c_after_b_adoption_lineage a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY journal unapplied'') END;
  INSERT INTO continuous_daily_write_evidence(spreadsheet_id,entity_id,sheet_id,sheet_name,source_version,source_digest,
    operation_token,marker,target_row,before_rows,before_columns,before_digest,payload_digest,created_at)
    SELECT a.spreadsheet_id,a.c_expense_id,a.daily_sheet_id,a.daily_sheet_name,1,a.c_source_digest,a.c_claim_token,
      NEW.marker,NEW.target_row,NEW.before_rows,NEW.before_columns,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
    FROM serial_pilot_release_c_after_b_adoption_lineage a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY evidence unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_daily_dispatch_guard','serial_pilot_release_c_daily_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_daily_dispatch_guard
BEFORE INSERT ON serial_pilot_release_c_daily_dispatches
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_dispatches s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.prepare_token IN (NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_authority a
   JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=a.round_id AND d.grant_digest=a.daily_grant_digest
     AND d.adoption_digest=a.adoption_digest AND d.lease_token=a.lease_token AND d.c_claim_token=a.c_claim_token
     AND d.c_source_revision=a.c_source_revision AND d.c_source_digest=a.c_source_digest
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
     AND m.entity_id=a.c_expense_id AND m.source_version=1 AND m.operation_token=a.c_claim_token
     AND m.marker=d.marker AND m.created_at=d.prepared_at
   JOIN stable_projection_writes j ON j.spreadsheet_id=a.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=a.c_expense_id
     AND j.projection=''DAILY'' AND j.sheet_id=a.daily_sheet_id AND j.sheet_name=a.daily_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=a.c_claim_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=a.spreadsheet_id AND w.entity_id=a.c_expense_id
     AND w.sheet_id=a.daily_sheet_id AND w.sheet_name=a.daily_sheet_name AND w.source_version=1 AND w.source_digest=d.c_source_digest
     AND w.operation_token=a.c_claim_token AND w.marker=d.marker AND w.target_row=d.target_row AND w.before_rows=d.before_rows
     AND w.before_columns=d.before_columns AND w.before_digest=d.before_digest AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at
   WHERE a.round_id=NEW.round_id AND d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest
     AND d.prepared_at<=NEW.started_at
     AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>j.rowid AND (q.operation_token=a.c_claim_token OR
       (q.entity_type=''EXPENSE'' AND (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))))
     AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>m.rowid AND
       (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>w.rowid AND
       (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id)))
BEGIN SELECT RAISE(ABORT,''release C DAILY dispatch fenced''); END'),
 ('trigger','serial_pilot_release_c_daily_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_daily_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations a
  WHERE a.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR (OLD.entity_type=''EXPENSE'' AND (OLD.entity_id=a.c_expense_id OR substr(OLD.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
    OR (NEW.entity_type=''EXPENSE'' AND (NEW.entity_id=a.c_expense_id OR substr(NEW.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')))
 AND NOT (NEW.rowid=OLD.rowid AND OLD.entity_type=''EXPENSE'' AND OLD.projection=''DAILY'' AND OLD.source_version=1
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q
     JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=q.round_id AND s.dispatch_token=q.dispatch_token AND s.request_digest=q.request_digest
     JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
       AND d.request_digest=s.request_digest AND d.prepared_at=OLD.updated_at AND d.c_source_digest=OLD.source_digest
     JOIN serial_pilot_release_c_after_b_reservations a ON a.round_id=d.round_id AND a.c_claim_token=d.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
       AND b.daily_sheet_id=OLD.sheet_id
     WHERE q.journal_rowid=OLD.rowid AND q.verified_at=NEW.updated_at
       AND a.c_expense_id=OLD.entity_id AND a.c_claim_token=OLD.operation_token
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=OLD.spreadsheet_id
         AND i.entity_type=OLD.entity_type AND i.entity_id=OLD.entity_id AND i.projection=OLD.projection)))
BEGIN SELECT RAISE(ABORT,''release C projection journal fenced''); END'),
 ('trigger','serial_pilot_release_c_daily_prepare_no_update','serial_pilot_release_c_daily_preparations',
  'CREATE TRIGGER serial_pilot_release_c_daily_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_preparations
BEGIN SELECT RAISE(ABORT,''release C DAILY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_prepare_no_delete','serial_pilot_release_c_daily_preparations',
  'CREATE TRIGGER serial_pilot_release_c_daily_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_preparations
BEGIN SELECT RAISE(ABORT,''release C DAILY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_dispatch_no_update','serial_pilot_release_c_daily_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_daily_dispatch_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_dispatches
BEGIN SELECT RAISE(ABORT,''release C DAILY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_dispatch_no_delete','serial_pilot_release_c_daily_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_daily_dispatch_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_dispatches
BEGIN SELECT RAISE(ABORT,''release C DAILY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id)
    OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid AND m.operation_token=p.c_claim_token))
 AND NOT (NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid OR m.operation_token=NEW.operation_token
     OR (m.spreadsheet_id=NEW.spreadsheet_id AND m.sheet_id=NEW.sheet_id AND m.marker=NEW.marker))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.entity_id=a.c_expense_id
       AND NEW.source_version=1 AND NEW.operation_token=d.c_claim_token AND NEW.marker=d.marker AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C provider marker fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  OR EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid AND j.operation_token=p.c_claim_token))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''DAILY'' AND NEW.source_version=1 AND NEW.state=''IN_FLIGHT''
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid OR j.operation_token=NEW.operation_token)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
       AND m.marker=d.marker AND m.entity_id=a.c_expense_id AND m.operation_token=d.c_claim_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.sheet_name=a.daily_sheet_name
       AND NEW.entity_id=a.c_expense_id AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.c_claim_token
       AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_daily_evidence','continuous_daily_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_daily_evidence
BEFORE INSERT ON continuous_daily_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''
    OR EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid=NEW.rowid AND w.operation_token=p.c_claim_token))
 AND NOT (NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid=NEW.rowid OR w.operation_token=NEW.operation_token
     OR (w.spreadsheet_id=NEW.spreadsheet_id AND w.entity_id=NEW.entity_id))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN stable_projection_writes j ON j.spreadsheet_id=a.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=a.c_expense_id
       AND j.projection=''DAILY'' AND j.operation_token=d.c_claim_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.entity_id=a.c_expense_id AND NEW.sheet_id=a.daily_sheet_id
       AND NEW.sheet_name=a.daily_sheet_name AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest
       AND NEW.operation_token=d.c_claim_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
       AND NEW.before_rows=d.before_rows AND NEW.before_columns=d.before_columns AND NEW.before_digest=d.before_digest
       AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END')
)
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema seen
  WHERE seen.type=e.kind AND seen.name=e.name AND seen.tbl_name=e.subject AND seen.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_daily_proof_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_daily_proof_grants','serial_pilot_release_c_daily_proof_grants',
  'CREATE TABLE serial_pilot_release_c_daily_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_dispatches(round_id),
  adoption_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(adoption_digest),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(lease_token),
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(c_claim_token),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  dispatch_token TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_daily_proofs','serial_pilot_release_c_daily_proofs',
  'CREATE TABLE serial_pilot_release_c_daily_proofs (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_dispatches(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_proof_grants(grant_digest),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  journal_rowid INTEGER NOT NULL CHECK(journal_rowid>0),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB ''*[^a-f0-9]*''),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_daily_proof_scope','serial_pilot_release_c_daily_proof_scope',
  'CREATE VIEW serial_pilot_release_c_daily_proof_scope AS
SELECT a.* FROM serial_pilot_release_c_daily_spent a
JOIN serial_pilot_rounds r ON r.round_id=a.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes sc ON sc.round_id=a.round_id AND sc.spreadsheet_id=a.spreadsheet_id
  AND sc.fingerprint=a.incident_fingerprint AND sc.source_revision=a.c_source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=a.c_source_revision
JOIN stable_sync_cutover cut ON cut.singleton=1 AND cut.state=''ACTIVE''
JOIN continuous_daily_cutovers w ON w.spreadsheet_id=a.spreadsheet_id AND w.state=''ACTIVE''
  AND w.legacy_sheet_id=a.notice_sheet_id AND w.legacy_sheet_name=a.notice_sheet_name
  AND w.continuous_sheet_id=a.daily_sheet_id AND w.continuous_sheet_name=a.daily_sheet_name
  AND w.raw_sheet_id=a.raw_sheet_id AND w.raw_sheet_name=a.raw_sheet_name
  AND w.detail_sheet_id=a.detail_sheet_id AND w.detail_sheet_name=a.detail_sheet_name
JOIN expense_events source ON source.expense_id=a.c_expense_id AND source.version=1 AND source.status=''CONFIRMED''
  AND date(source.transaction_date,''+0 days'')=source.transaction_date AND substr(source.transaction_date,1,7)=a.posting_month
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=a.c_expense_id AND e.target_version=1 AND e.state=''ARMED''
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=1 AND j.updated_at=a.adopted_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
  AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=a.adopted_at
  AND c.notice_stamp=a.c_pause_stamp AND c.notice_identity=a.origin_notice_identity
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state=''ADMITTED''
  AND o.verified_at IS NULL AND o.admitted_at=a.adopted_at
JOIN stable_sheet_pacing p ON p.spreadsheet_id=a.spreadsheet_id AND p.last_admission_ms=a.pacing_admitted_ms
  AND p.window_minute=a.pacing_admitted_ms/60000 AND p.reserved_units=52 AND p.total_admissions=a.pacing_total_admissions
WHERE a.journal_state=''IN_FLIGHT'' AND a.journal_updated_at=a.prepared_at
  AND a.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=a.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||a.c_expense_id||'':1'',''EXPENSE:''||a.c_expense_id||'':2''))
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=a.c_expense_id AND q.spreadsheet_id=a.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>a.journal_rowid AND (q.operation_token=a.c_claim_token OR
    (q.entity_type=''EXPENSE'' AND (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>a.marker_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>a.evidence_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=a.c_expense_id OR substr(q.entity_key,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=a.c_claim_token OR
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=a.c_expense_id
    OR (q.spreadsheet_id=a.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=a.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_daily_proof_authority','serial_pilot_release_c_daily_proof_authority',
  'CREATE VIEW serial_pilot_release_c_daily_proof_authority AS
SELECT a.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence
FROM serial_pilot_release_c_daily_proof_scope a
JOIN serial_pilot_release_c_daily_proof_grants g ON g.round_id=a.round_id AND g.adoption_digest=a.adoption_digest
  AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token AND g.c_source_revision=a.c_source_revision
  AND g.c_source_digest=a.c_source_digest AND g.dispatch_token=a.dispatch_token AND g.request_digest=a.request_digest
  AND a.started_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_grants other
    WHERE other.round_id=g.round_id AND other.grant_digest<>g.grant_digest
      AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_daily_proof_positive','serial_pilot_release_c_daily_proof_positive',
  'CREATE VIEW serial_pilot_release_c_daily_proof_positive AS
SELECT a.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence,q.preimage_digest,q.proof_digest,q.verified_at
FROM serial_pilot_release_c_daily_spent a
JOIN serial_pilot_release_c_daily_proofs q ON q.round_id=a.round_id AND q.dispatch_token=a.dispatch_token
  AND q.request_digest=a.request_digest AND q.journal_rowid=a.journal_rowid
JOIN serial_pilot_release_c_daily_proof_grants g ON g.grant_digest=q.grant_digest AND g.round_id=a.round_id
  AND g.adoption_digest=a.adoption_digest AND g.lease_token=a.lease_token AND g.c_claim_token=a.c_claim_token
  AND g.c_source_revision=a.c_source_revision AND g.c_source_digest=a.c_source_digest AND g.dispatch_token=a.dispatch_token
  AND g.request_digest=a.request_digest AND a.started_at<=g.approved_at AND g.approved_at<=q.verified_at AND q.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR q.verified_at<=g.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=a.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=a.c_expense_id AND i.projection=''DAILY'' AND i.sheet_id=a.daily_sheet_id AND i.sheet_name=a.daily_sheet_name
  AND i.source_version=1 AND i.source_digest=a.c_source_digest AND i.preimage_width=a.before_columns
  AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE a.journal_state=''VERIFIED'' AND a.journal_updated_at=q.verified_at'),
 ('trigger','serial_pilot_release_c_daily_proof_grant_guard','serial_pilot_release_c_daily_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_c_daily_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_scope a WHERE a.round_id=NEW.round_id AND a.adoption_digest=NEW.adoption_digest
   AND a.lease_token=NEW.lease_token AND a.c_claim_token=NEW.c_claim_token AND a.c_source_revision=NEW.c_source_revision
   AND a.c_source_digest=NEW.c_source_digest AND a.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest
   AND a.started_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C DAILY proof grant unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_proof_grant_update','serial_pilot_release_c_daily_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_c_daily_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.adoption_digest<>NEW.adoption_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_source_revision<>NEW.c_source_revision
 OR OLD.c_source_digest<>NEW.c_source_digest OR OLD.dispatch_token<>NEW.dispatch_token OR OLD.request_digest<>NEW.request_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DAILY proof grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_proof_grant_no_delete','serial_pilot_release_c_daily_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_proof_grants
BEGIN SELECT RAISE(ABORT,''release C DAILY proof grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_proof_guard','serial_pilot_release_c_daily_proofs',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_guard
BEFORE INSERT ON serial_pilot_release_c_daily_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id
   OR q.grant_digest=NEW.grant_digest OR q.dispatch_token=NEW.dispatch_token OR q.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_authority a WHERE a.round_id=NEW.round_id
   AND a.proof_grant_digest=NEW.grant_digest AND a.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest
   AND a.journal_rowid=NEW.journal_rowid)
BEGIN SELECT RAISE(ABORT,''release C DAILY proof unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_proof_apply','serial_pilot_release_c_daily_proofs',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_apply
AFTER INSERT ON serial_pilot_release_c_daily_proofs
BEGIN
  UPDATE stable_projection_writes SET state=''VERIFIED'',updated_at=NEW.verified_at
    WHERE rowid=NEW.journal_rowid AND state=''IN_FLIGHT'';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY proof journal unapplied'') END;
  INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
    source_version,source_digest,preimage_width,preimage_digest,created_at)
    SELECT j.spreadsheet_id,j.entity_type,j.entity_id,j.projection,j.sheet_id,j.sheet_name,j.source_version,j.source_digest,
      d.before_columns,NEW.preimage_digest,NEW.verified_at
    FROM stable_projection_writes j JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=NEW.round_id
      AND d.c_claim_token=j.operation_token AND d.c_source_digest=j.source_digest
    WHERE j.rowid=NEW.journal_rowid AND j.state=''VERIFIED'' AND j.updated_at=NEW.verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY proof preimage unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_daily_proof_no_update','serial_pilot_release_c_daily_proofs',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_proofs
BEGIN SELECT RAISE(ABORT,''release C DAILY proof immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_proof_no_delete','serial_pilot_release_c_daily_proofs',
  'CREATE TRIGGER serial_pilot_release_c_daily_proof_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_proofs
BEGIN SELECT RAISE(ABORT,''release C DAILY proof retained''); END'),
 ('trigger','serial_pilot_release_c_daily_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_daily_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations a
  WHERE a.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR (OLD.entity_type=''EXPENSE'' AND (OLD.entity_id=a.c_expense_id OR substr(OLD.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
    OR (NEW.entity_type=''EXPENSE'' AND (NEW.entity_id=a.c_expense_id OR substr(NEW.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')))
 AND NOT (NEW.rowid=OLD.rowid AND OLD.entity_type=''EXPENSE'' AND OLD.projection=''DAILY'' AND OLD.source_version=1
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q
     JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=q.round_id AND s.dispatch_token=q.dispatch_token AND s.request_digest=q.request_digest
     JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
       AND d.request_digest=s.request_digest AND d.prepared_at=OLD.updated_at AND d.c_source_digest=OLD.source_digest
     JOIN serial_pilot_release_c_after_b_reservations a ON a.round_id=d.round_id AND a.c_claim_token=d.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
       AND b.daily_sheet_id=OLD.sheet_id
     WHERE q.journal_rowid=OLD.rowid AND q.verified_at=NEW.updated_at
       AND a.c_expense_id=OLD.entity_id AND a.c_claim_token=OLD.operation_token
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=OLD.spreadsheet_id
         AND i.entity_type=OLD.entity_type AND i.entity_id=OLD.entity_id AND i.projection=OLD.projection)))
BEGIN SELECT RAISE(ABORT,''release C projection journal fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_daily_proof_integrity AS
SELECT verified FROM serial_pilot_release_c_daily_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_catalogue);
