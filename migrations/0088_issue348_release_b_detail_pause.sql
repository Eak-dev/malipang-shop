-- Notice-only DETAIL pause receipts are scoped to one item ordinal and operation.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  operation_token TEXT NOT NULL CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_detail_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_pause_attempts (
  operation_token TEXT PRIMARY KEY CHECK(length(operation_token)=36),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_pause_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  UNIQUE(round_id,stage_index)
) STRICT;

-- 0087 admits ordinal one only. A typed successor can extend this input with
-- later DETAIL admissions and their predecessor READY without per-item tables.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_pause_lineage AS
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.first_item_id AS item_id,d.detail_ready_digest AS predecessor_ready_digest,
  d.detail_ready_status AS ready_status,d.detail_ready_stamp AS ready_stamp,d.detail_operation_token AS operation_token,
  d.detail_lease_token AS lease_token,d.detail_lease_until AS lease_until,d.detail_pacing_limit AS pacing_limit,d.detail_admitted_at AS admitted_at,
  d.ledger_before_rows+(d.ledger_write_mode='APPEND') AS raw_rows
FROM serial_pilot_release_b_detail_admission_intents d
WHERE d.next_stage='DETAIL' AND d.stage_index BETWEEN 1 AND 500 AND d.stage_index<=d.item_count
  AND d.first_item_id=json_extract(d.plan_json,'$['||(d.stage_index-1)||']');

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_pause_retained AS
SELECT p.*
FROM serial_pilot_release_b_detail_pause_lineage p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes round_scope ON round_scope.round_id=p.round_id AND round_scope.spreadsheet_id=p.spreadsheet_id
  AND round_scope.fingerprint=p.incident_fingerprint AND round_scope.source_revision=p.source_revision
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state='ACTIVE'
JOIN expense_events e ON e.expense_id=p.expense_id AND e.version=1 AND e.status='CONFIRMED'
  AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs ep ON ep.epoch_id=p.epoch_id AND ep.spreadsheet_id=p.spreadsheet_id AND ep.state='ARMED'
  AND ep.target_type='EXPENSE' AND ep.target_key=p.expense_id AND ep.target_version=p.source_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status='PROCESSING' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.admitted_at
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=p.spreadsheet_id
  AND pace.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER)
  AND pace.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER) AND pace.reserved_units BETWEEN 52 AND p.pacing_limit
WHERE p.source_version=1 AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE' AND w.projection='DETAIL'
      AND w.entity_id=p.expense_id||'|'||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection='DETAIL' AND w.entity_id=p.expense_id||'|'||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.expense_id||'|'||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_detail_pause_retained p
JOIN serial_pilot_release_b_detail_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admitted_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s
      JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_detail_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p WHERE p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.pause_grant_digest=NEW.grant_digest
   AND p.mode='DISPATCH' AND NEW.pause_stamp<>p.ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find',p.ready_status,'replacement','พักแก้ไฟล์','matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.ready_stamp,'replacement',NEW.pause_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p JOIN serial_pilot_release_b_detail_pause_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH'
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p JOIN serial_pilot_release_b_detail_pause_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_detail_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode='OBSERVE'
   AND p.item_id=NEW.item_id AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_results
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_results
BEGIN SELECT RAISE(ABORT,'release B DETAIL PAUSE evidence retained'); END;

-- SQLite and Wrangler omit IF NOT EXISTS and may normalize whitespace.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_pause_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_detail_pause_lineage','serial_pilot_release_b_detail_pause_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_pause_lineage AS
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.first_item_id AS item_id,d.detail_ready_digest AS predecessor_ready_digest,
  d.detail_ready_status AS ready_status,d.detail_ready_stamp AS ready_stamp,d.detail_operation_token AS operation_token,
  d.detail_lease_token AS lease_token,d.detail_lease_until AS lease_until,d.detail_pacing_limit AS pacing_limit,d.detail_admitted_at AS admitted_at,
  d.ledger_before_rows+(d.ledger_write_mode=''APPEND'') AS raw_rows
FROM serial_pilot_release_b_detail_admission_intents d
WHERE d.next_stage=''DETAIL'' AND d.stage_index BETWEEN 1 AND 500 AND d.stage_index<=d.item_count
  AND d.first_item_id=json_extract(d.plan_json,''$[''||(d.stage_index-1)||'']'')'),
 ('view','serial_pilot_release_b_detail_pause_retained','serial_pilot_release_b_detail_pause_retained',
  'CREATE VIEW serial_pilot_release_b_detail_pause_retained AS
SELECT p.*
FROM serial_pilot_release_b_detail_pause_lineage p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes round_scope ON round_scope.round_id=p.round_id AND round_scope.spreadsheet_id=p.spreadsheet_id
  AND round_scope.fingerprint=p.incident_fingerprint AND round_scope.source_revision=p.source_revision
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state=''ACTIVE''
JOIN expense_events e ON e.expense_id=p.expense_id AND e.version=1 AND e.status=''CONFIRMED''
  AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs ep ON ep.epoch_id=p.epoch_id AND ep.spreadsheet_id=p.spreadsheet_id AND ep.state=''ARMED''
  AND ep.target_type=''EXPENSE'' AND ep.target_key=p.expense_id AND ep.target_version=p.source_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.admitted_at
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=p.spreadsheet_id
  AND pace.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)
  AND pace.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER) AND pace.reserved_units BETWEEN 52 AND p.pacing_limit
WHERE p.source_version=1 AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE'' AND w.projection=''DETAIL''
      AND w.entity_id=p.expense_id||''|''||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection=''DETAIL'' AND w.entity_id=p.expense_id||''|''||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.expense_id||''|''||p.item_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_detail_pause_authority','serial_pilot_release_b_detail_pause_authority',
  'CREATE VIEW serial_pilot_release_b_detail_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_detail_pause_retained p
JOIN serial_pilot_release_b_detail_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_detail_pause_grant_guard','serial_pilot_release_b_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admitted_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s
      JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_detail_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode=''DISPATCH''
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_grant_update','serial_pilot_release_b_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_grant_no_delete','serial_pilot_release_b_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_attempt_guard','serial_pilot_release_b_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p WHERE p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.pause_grant_digest=NEW.grant_digest
   AND p.mode=''DISPATCH'' AND NEW.pause_stamp<>p.ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_spend_guard','serial_pilot_release_b_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p JOIN serial_pilot_release_b_detail_pause_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH''
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_result_guard','serial_pilot_release_b_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_detail_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p JOIN serial_pilot_release_b_detail_pause_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_detail_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode=''OBSERVE''
   AND p.item_id=NEW.item_id AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_attempt_no_update','serial_pilot_release_b_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_attempt_no_delete','serial_pilot_release_b_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_spend_no_update','serial_pilot_release_b_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_spend_no_delete','serial_pilot_release_b_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_result_no_update','serial_pilot_release_b_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_pause_result_no_delete','serial_pilot_release_b_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL PAUSE evidence retained''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
)
SELECT verified FROM serial_pilot_release_b_detail_admission_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));
