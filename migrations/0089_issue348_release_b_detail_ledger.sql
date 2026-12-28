-- Canonical DETAIL intent and one-use dispatch for the exact retained DETAIL PAUSE.

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_pause_results(operation_token) CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ledger_preparations (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB '*[^a-f0-9]*'),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker='LWC_'||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode='REPLACE' AND target_row<=before_rows
      AND substr(reservation_marker,1,length('MPL1_EMPTY_'||target_row||'_'))='MPL1_EMPTY_'||target_row||'_'
      AND length(reservation_marker)=length('MPL1_EMPTY_'||target_row||'_')+32
      AND substr(reservation_marker,-32) NOT GLOB '*[^a-f0-9]*')
    OR (write_mode='APPEND' AND target_row=before_rows+1 AND reservation_marker='MPL1_APPEND_'||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB '*[^a-f0-9]*'),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB '*[^a-f0-9]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^a-f0-9]*'),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,'$.requests') IS 'array'
    AND json_array_length(request_body,'$.requests')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ledger_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_ledger_preparations(operation_token),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_lineage AS
SELECT p.*,p.expense_id||'|'||p.item_id AS ledger_entity_id,
  r.observation_digest AS pause_digest,r.verified_at AS pause_verified_at,a.pause_stamp
FROM serial_pilot_release_b_detail_pause_lineage p
JOIN serial_pilot_release_b_detail_pause_results r ON r.operation_token=p.operation_token
  AND r.round_id=p.round_id AND r.stage_index=p.stage_index AND r.item_id=p.item_id
  AND r.lease_token=p.lease_token AND r.plan_digest=p.plan_digest
JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=p.operation_token
  AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
  AND p.admitted_at<=a.prepared_at
JOIN serial_pilot_release_b_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND s.started_at>=a.prepared_at
JOIN serial_pilot_release_b_detail_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
  AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
  AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
  AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
  AND observer.mode='OBSERVE' AND observer.observer_attempt_token=a.attempt_token AND observer.round_id=p.round_id
  AND observer.stage_index=p.stage_index AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token
  AND observer.plan_digest=p.plan_digest AND observer.owner_grant_digest=p.owner_grant_digest
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_prepared_identity AS
SELECT p.*,d.grant_digest,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at
FROM serial_pilot_release_b_detail_ledger_lineage p
JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=p.operation_token AND d.round_id=p.round_id AND d.stage_index=p.stage_index
JOIN serial_pilot_release_b_detail_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index
  AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_retained AS
SELECT p.*,journal.state AS ledger_state,m.rowid AS ledger_marker_rowid,
  journal.rowid AS ledger_journal_rowid,evidence.rowid AS ledger_evidence_rowid
FROM serial_pilot_release_b_detail_ledger_prepared_identity p
JOIN stable_recovery_operations applied ON applied.operation_token=p.operation_token AND applied.epoch_id=p.epoch_id
  AND applied.admitted_at=p.admitted_at AND (applied.state='ADMITTED' AND applied.verified_at IS NULL
    OR applied.state='VERIFIED' AND applied.verified_at>=p.admitted_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
  AND m.marker=p.ledger_reservation_marker AND m.entity_id=p.ledger_entity_id AND m.source_version=1
  AND m.operation_token=p.operation_token AND m.created_at=p.ledger_prepared_at
JOIN stable_projection_writes journal ON journal.spreadsheet_id=p.spreadsheet_id AND journal.entity_type='EXPENSE'
  AND journal.entity_id=p.ledger_entity_id AND journal.projection='DETAIL' AND journal.sheet_id=p.detail_sheet_id
  AND journal.sheet_name=p.detail_sheet_name AND journal.source_version=1 AND journal.source_digest=p.source_digest
  AND journal.operation_token=p.operation_token
  AND ((journal.state='IN_FLIGHT' AND journal.updated_at=p.ledger_prepared_at) OR journal.state='VERIFIED')
JOIN continuous_ledger_write_evidence evidence ON evidence.spreadsheet_id=p.spreadsheet_id AND evidence.entity_id=p.ledger_entity_id
  AND evidence.projection='DETAIL' AND evidence.operation_kind='CONFIRM'
  AND evidence.sheet_id=p.detail_sheet_id AND evidence.sheet_name=p.detail_sheet_name AND evidence.source_version=1
  AND evidence.operation_token=p.operation_token AND evidence.marker=p.ledger_marker AND evidence.target_row=p.ledger_target_row
  AND evidence.before_rows=p.ledger_before_rows AND evidence.write_mode=p.ledger_write_mode AND evidence.before_digest=p.ledger_before_digest
  AND evidence.payload_digest=p.ledger_payload_digest AND evidence.created_at=p.ledger_prepared_at;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_scope AS
WITH lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ledger_lineage)
SELECT p.*
FROM lineage p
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
WHERE p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.source_version=1 AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid IS NOT
    (SELECT d.ledger_journal_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state='IN_FLIGHT')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE' AND w.projection='DETAIL'
      AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid IS NOT
    (SELECT d.ledger_evidence_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state='IN_FLIGHT')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection='DETAIL' AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.rowid IS NOT
    (SELECT d.ledger_marker_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state='IN_FLIGHT')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.ledger_entity_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_authority AS
SELECT p.*,g.grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_b_detail_ledger_scope p
JOIN serial_pilot_release_b_detail_ledger_grants g ON g.round_id=p.round_id AND g.operation_token=p.operation_token
  AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token AND g.pause_digest=p.pause_digest
  AND g.plan_digest=p.plan_digest AND g.owner_grant_digest=p.owner_grant_digest AND p.pause_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at<=p.lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_grants other
    WHERE (other.operation_token=p.operation_token OR (other.round_id=p.round_id AND other.stage_index=p.stage_index))
      AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.operation_token=NEW.operation_token OR (d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index
   AND p.plan_digest=NEW.plan_digest AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token AND p.pause_digest=NEW.pause_digest
   AND p.pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.lease_token<>NEW.lease_token
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.plan_digest<>NEW.plan_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_preparations
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR (d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index)
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_authority p WHERE p.round_id=NEW.round_id
   AND p.operation_token=NEW.operation_token AND p.stage_index=NEW.stage_index AND p.grant_digest=NEW.grant_digest
   AND ((NEW.write_mode='REPLACE' AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.sheetId')=p.detail_sheet_id
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.startRowIndex')=NEW.target_row-1
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.endRowIndex')=NEW.target_row
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.startColumnIndex')=25
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.endColumnIndex')=26
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.find')=NEW.reservation_marker
     AND json_type(NEW.request_body,'$.requests[0].findReplace.replacement')='text'
     AND json_type(NEW.request_body,'$.requests[0].findReplace.matchCase')='true'
     AND json_type(NEW.request_body,'$.requests[0].findReplace.matchEntireCell')='true'
     AND json_type(NEW.request_body,'$.requests[0].findReplace.searchByRegex')='false'
     AND json_type(NEW.request_body,'$.requests[0].findReplace.includeFormulas')='false'
     AND (SELECT count(*) FROM json_each(NEW.request_body,'$.requests[0]'))=1)
    OR (NEW.write_mode='APPEND' AND json_extract(NEW.request_body,'$.requests[0].appendCells.sheetId')=p.detail_sheet_id
      AND json_extract(NEW.request_body,'$.requests[0].appendCells.fields')='userEnteredValue'
      AND json_array_length(NEW.request_body,'$.requests[0].appendCells.rows')=1
      AND json_array_length(NEW.request_body,'$.requests[0].appendCells.rows[0].values')=26
      AND json_type(NEW.request_body,'$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue')='text'
      AND (SELECT count(*) FROM json_each(NEW.request_body,'$.requests[0]'))=1)))
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger preparation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_b_detail_ledger_preparations
BEGIN
 INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
   SELECT spreadsheet_id,detail_sheet_id,NEW.reservation_marker,ledger_entity_id,1,operation_token,NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL marker unapplied') END;
 INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at)
   SELECT spreadsheet_id,'EXPENSE',ledger_entity_id,'DETAIL',detail_sheet_id,detail_sheet_name,1,source_digest,operation_token,'IN_FLIGHT',NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL journal unapplied') END;
 INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
   source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
   SELECT spreadsheet_id,ledger_entity_id,'DETAIL','CONFIRM',detail_sheet_id,detail_sheet_name,1,operation_token,NEW.marker,
     NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL evidence unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token=NEW.prepare_token OR s.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_authority p WHERE p.operation_token=NEW.operation_token
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token
     AND d.grant_digest=p.grant_digest AND d.ledger_state='IN_FLIGHT' AND d.ledger_prepare_token=NEW.prepare_token
     AND d.ledger_request_digest=NEW.request_digest AND d.ledger_prepared_at<=NEW.started_at))
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger preparation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger preparation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL ledger spend retained'); END;

-- Keep existing DAILY/RAW fences and add only the typed DETAIL insert side effects.

DROP TRIGGER IF EXISTS serial_pilot_release_b_detail_no_projection;
CREATE TRIGGER serial_pilot_release_b_detail_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection='DETAIL' AND NEW.state='IN_FLIGHT' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider journal fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_detail_no_marker;
CREATE TRIGGER serial_pilot_release_b_detail_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.source_version=1 AND NEW.sheet_id=p.detail_sheet_id
    AND NEW.operation_token=p.operation_token AND NEW.marker=p.ledger_reservation_marker AND NEW.created_at=p.ledger_prepared_at)
 OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
  JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=m.operation_token AND d.reservation_marker=m.marker
  WHERE m.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider marker fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_detail_no_ledger_evidence;
CREATE TRIGGER serial_pilot_release_b_detail_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection='DETAIL' AND NEW.operation_kind='CONFIRM' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider evidence fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_adoption_no_projection;
CREATE TRIGGER serial_pilot_release_b_adoption_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type='EXPENSE'
    AND (NEW.entity_id=b.expense_id OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
 AND NOT (NEW.entity_type='EXPENSE' AND NEW.projection='DAILY' AND NEW.state='IN_FLIGHT'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
     JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=b.spreadsheet_id AND m.sheet_id=b.daily_sheet_id
       AND m.entity_id=b.expense_id AND m.source_version=b.source_version AND m.marker=d.marker AND m.operation_token=b.claim_token
     WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
       AND NEW.sheet_id=b.daily_sheet_id AND NEW.sheet_name=g.daily_sheet_name AND NEW.operation_token=b.claim_token
       AND NEW.source_digest=d.source_digest AND NEW.updated_at=d.prepared_at))
 AND NOT (NEW.entity_type='EXPENSE' AND NEW.projection='EXPENSE_RAW' AND NEW.state='IN_FLIGHT'
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
   JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=p.expense_id AND m.source_version=1
     AND m.operation_token=p.raw_operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_id=p.expense_id AND NEW.source_version=1
     AND NEW.sheet_id=p.raw_sheet_id AND NEW.sheet_name=p.raw_sheet_name AND NEW.operation_token=p.raw_operation_token
     AND NEW.source_digest=p.source_digest AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection='DETAIL' AND NEW.state='IN_FLIGHT' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_raw_ledger_evidence_fence;
CREATE TRIGGER serial_pilot_release_b_raw_ledger_evidence_fence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id WHERE a.operation_token=NEW.operation_token
    OR (NEW.spreadsheet_id=b.spreadsheet_id AND (NEW.entity_id=b.expense_id
      OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
  JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id WHERE NEW.spreadsheet_id=p.spreadsheet_id
   AND NEW.entity_id=p.expense_id AND NEW.projection='EXPENSE_RAW' AND NEW.operation_kind='CONFIRM' AND NEW.source_version=1
   AND NEW.sheet_id=p.raw_sheet_id AND NEW.sheet_name=p.raw_sheet_name AND NEW.operation_token=p.raw_operation_token
   AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode
   AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection='DETAIL' AND NEW.operation_kind='CONFIRM' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B RAW ledger evidence fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_b_detail_admission_integrity;
CREATE VIEW serial_pilot_release_b_detail_admission_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_detail_ready_lineage','serial_pilot_release_b_detail_ready_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_ready_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,p.source_digest,p.posting_month,
  p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,p.origin_notice_identity,p.origin_claim_token,p.lease_token,p.epoch_id,
  p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_admitted_at,p.pacing_limit,p.raw_proof_digest,p.raw_proof_verified_at,
  p.ledger_before_rows,p.ledger_write_mode,r.observation_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  a.ready_status AS detail_ready_status,a.ready_stamp AS detail_ready_stamp
FROM serial_pilot_release_b_raw_ready_lineage p
JOIN serial_pilot_release_b_raw_ready_results r ON r.round_id=p.round_id AND r.next_stage=''DETAIL''
  AND r.verified_at>=p.raw_proof_verified_at
JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_raw_ready_spends s ON s.round_id=r.round_id AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_raw_ready_grants original ON original.grant_digest=a.grant_digest AND original.round_id=p.round_id
  AND original.mode=''DISPATCH'' AND original.owner_grant_digest=p.owner_grant_digest AND original.proof_digest=p.raw_proof_digest
  AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.round_id=p.round_id
  AND observer.mode=''OBSERVE'' AND observer.observer_attempt_token=a.attempt_token
  AND observer.owner_grant_digest=p.owner_grant_digest AND observer.proof_digest=p.raw_proof_digest
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 ('view','serial_pilot_release_b_detail_admission_scope','serial_pilot_release_b_detail_admission_scope',
  'CREATE VIEW serial_pilot_release_b_detail_admission_scope AS
SELECT d.* FROM serial_pilot_release_b_detail_ready_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_scope raw WHERE raw.round_id=d.round_id
  AND raw.raw_lease_token=d.raw_lease_token AND raw.raw_operation_token=d.raw_operation_token AND raw.raw_proof_digest=d.raw_proof_digest
  AND raw.raw_proof_verified_at=d.raw_proof_verified_at)
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=d.epoch_id AND o.state=''ADMITTED''
   AND o.operation_token<>d.raw_operation_token)
 AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status=''PROCESSING'' AND j.job_id<>d.job_id)
 AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status=''PROCESSING'')'),
 ('view','serial_pilot_release_b_detail_admission_authority','serial_pilot_release_b_detail_admission_authority',
  'CREATE VIEW serial_pilot_release_b_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_admission_scope p
JOIN serial_pilot_release_b_detail_admission_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.ready_digest=p.detail_ready_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_detail_admission_intents','serial_pilot_release_b_detail_admission_intents',
  'CREATE VIEW serial_pilot_release_b_detail_admission_intents AS
SELECT p.*,a.grant_digest AS detail_admission_grant_digest,a.admission_token AS detail_admission_token,a.plan_json,a.plan_digest,a.item_count,a.first_item_id,a.stage_index,a.next_stage,
  a.operation_token AS detail_operation_token,a.lease_token AS detail_lease_token,a.lease_until AS detail_lease_until,a.pacing_limit AS detail_pacing_limit,
  a.admitted_at AS detail_admitted_at,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_ready_lineage p
JOIN serial_pilot_release_b_detail_admissions a ON a.round_id=p.round_id AND a.ready_digest=p.detail_ready_digest
JOIN serial_pilot_release_b_detail_admission_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.ready_digest=p.detail_ready_digest
  AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)'),
 ('view','serial_pilot_release_b_empty_detail_final_cursors','serial_pilot_release_b_empty_detail_final_cursors',
  'CREATE VIEW serial_pilot_release_b_empty_detail_final_cursors AS
SELECT round_id,detail_admission_grant_digest,detail_ready_digest,source_revision,source_digest,plan_digest,job_id,
  raw_operation_token,raw_lease_token,detail_admitted_at,next_stage
FROM serial_pilot_release_b_detail_admission_intents WHERE item_count=0 AND next_stage=''FINAL'''),
 ('trigger','serial_pilot_release_b_detail_admission_grant_guard','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND p.detail_ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_grant_update','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at
 OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_grant_no_delete','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admission_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_guard','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token=NEW.admission_token OR a.operation_token IN (NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR (p.raw_lease_token NOT IN (NEW.operation_token,NEW.lease_token)
     AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token) AND p.origin_claim_token NOT IN (NEW.operation_token,NEW.lease_token)))
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.expense_id
        AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>''item_''
         OR substr(item.item_id,6) GLOB ''*[^a-zA-Z0-9_-]*'' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.expense_id
           AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_apply','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_apply
AFTER INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.item_count>0
BEGIN
 UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
   reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
   last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
   AND i.spreadsheet_id=stable_sheet_pacing.spreadsheet_id
   AND stable_sheet_pacing.last_admission_ms=CAST(round(unixepoch(i.raw_admitted_at,''subsec'')*1000) AS INTEGER)
   AND stable_sheet_pacing.window_minute=CAST(unixepoch(i.raw_admitted_at)/60 AS INTEGER)
   AND stable_sheet_pacing.reserved_units BETWEEN 52 AND i.pacing_limit)
   AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-last_admission_ms>=75000
   AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL pacing unapplied'') END;
 UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.job_id=sync_jobs.job_id AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=2
    AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
    AND sync_jobs.lease_token=i.raw_lease_token AND sync_jobs.lease_until=i.raw_lease_until
    AND sync_jobs.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL job unapplied'') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND i.raw_operation_token=stable_workbook_claims.operation_token
    AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
    AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
    AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL claim unapplied'') END;
 UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
 WHERE state=''ADMITTED'' AND verified_at IS NULL AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i
   WHERE i.round_id=NEW.round_id AND i.epoch_id=stable_recovery_operations.epoch_id
   AND i.raw_operation_token=stable_recovery_operations.operation_token AND i.raw_admitted_at=stable_recovery_operations.admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL predecessor unapplied'') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT NEW.operation_token,epoch_id,''ADMITTED'',NEW.admitted_at
   FROM serial_pilot_release_b_detail_admission_intents WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_detail_admission_no_update','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission immutable''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_no_delete','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission retained''); END'),
 ('trigger','serial_pilot_release_b_detail_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
  WHERE a.operation_token IS NOT NULL AND (a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token)))
BEGIN SELECT RAISE(ABORT,''release B DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection=''DETAIL'' AND NEW.state=''IN_FLIGHT'' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.source_version=1 AND NEW.sheet_id=p.detail_sheet_id
    AND NEW.operation_token=p.operation_token AND NEW.marker=p.ledger_reservation_marker AND NEW.created_at=p.ledger_prepared_at)
 OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
  JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=m.operation_token AND d.reservation_marker=m.marker
  WHERE m.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider marker fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection=''DETAIL'' AND NEW.operation_kind=''CONFIRM'' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL publication fenced''); END'),
 ('trigger','serial_pilot_release_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN sync_jobs s ON s.job_id=b.job_id
  WHERE s.rowid IN (OLD.rowid,NEW.rowid) OR b.job_id IN (OLD.job_id,NEW.job_id)
  OR (OLD.entity_type=''EXPENSE'' AND b.expense_id=OLD.entity_key AND b.source_version=OLD.entity_version)
  OR (NEW.entity_type=''EXPENSE'' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.job_id=OLD.job_id
     AND l.stage=''DAILY'' AND l.lease_token=NEW.lease_token AND l.lease_until=NEW.lease_until AND l.issued_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND OLD.last_error IS NULL AND NEW.status=''REVIEW'' AND NEW.attempt_count=0 AND NEW.lease_token IS NULL
   AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL AND NEW.last_error=''ISSUE348_RELEASE_B_PARKED_UNADOPTED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.job_id=OLD.job_id
     JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state=''ARMED''
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND NEW.attempt_count=1
   AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.status=''PENDING''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.last_error=''ISSUE348_RELEASE_B_RAW_READY''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_scope b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id
     WHERE b.job_id=OLD.job_id AND b.lease_token=OLD.lease_token AND b.lease_until=OLD.lease_until
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_B_RAW_READY''
   AND OLD.next_attempt_at IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=r.round_id AND a.admitted_at=NEW.updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.job_id=OLD.job_id
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.raw_operation_token AND c.state=''HELD''
     AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     AND c.updated_at=i.raw_admitted_at WHERE i.job_id=OLD.job_id AND i.next_stage=''DETAIL''
     AND i.raw_lease_token=OLD.lease_token AND i.raw_lease_until=OLD.lease_until AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_lease_token=NEW.lease_token AND i.detail_lease_until=NEW.lease_until AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN
  SELECT CASE WHEN NEW.status=''PROCESSING'' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,''release B job mutation fenced'') END;
END'),
 ('trigger','serial_pilot_release_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND NEW.created_at=OLD.created_at AND NEW.review_reason IS OLD.review_reason
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
        AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions adopted ON adopted.round_id=b.round_id AND adopted.adopted_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.updated_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
       AND OLD.notice_stamp=b.origin_notice_stamp AND OLD.notice_identity=b.origin_notice_identity
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     AND j.updated_at=i.detail_admitted_at WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.next_stage=''DETAIL''
     AND i.raw_operation_token=OLD.operation_token AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B workbook claim retained''); END'),
 ('trigger','serial_pilot_release_b_adoption_no_operation_update','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.claim_token IN (OLD.operation_token,NEW.operation_token) OR b.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=NEW.verified_at
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=OLD.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PENDING'' AND j.attempt_count=1
       AND j.last_error=''ISSUE348_RELEASE_B_RAW_READY'' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.epoch_id=OLD.epoch_id AND b.claim_token=OLD.operation_token))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token AND c.state=''HELD''
     AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until AND j.updated_at=i.detail_admitted_at
     WHERE i.next_stage=''DETAIL'' AND i.epoch_id=OLD.epoch_id AND i.raw_operation_token=OLD.operation_token
       AND i.raw_admitted_at=OLD.admitted_at AND i.detail_admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END'),
 ('trigger','serial_pilot_release_b_provider_fence','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.admitted_at
   JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
     AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   WHERE b.epoch_id=NEW.epoch_id AND b.claim_token=NEW.operation_token))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
       AND c.review_reason IS NULL AND c.updated_at=a.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.epoch_id=NEW.epoch_id))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.raw_operation_token AND prior.admitted_at=i.raw_admitted_at
     AND prior.state=''VERIFIED'' AND prior.verified_at=i.detail_admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.updated_at=i.detail_admitted_at
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     WHERE i.next_stage=''DETAIL'' AND i.epoch_id=NEW.epoch_id
       AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
)
SELECT verified FROM serial_pilot_release_b_raw_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ledger_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_detail_ledger_lineage','serial_pilot_release_b_detail_ledger_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_ledger_lineage AS
SELECT p.*,p.expense_id||''|''||p.item_id AS ledger_entity_id,
  r.observation_digest AS pause_digest,r.verified_at AS pause_verified_at,a.pause_stamp
FROM serial_pilot_release_b_detail_pause_lineage p
JOIN serial_pilot_release_b_detail_pause_results r ON r.operation_token=p.operation_token
  AND r.round_id=p.round_id AND r.stage_index=p.stage_index AND r.item_id=p.item_id
  AND r.lease_token=p.lease_token AND r.plan_digest=p.plan_digest
JOIN serial_pilot_release_b_detail_pause_attempts a ON a.operation_token=p.operation_token
  AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
  AND p.admitted_at<=a.prepared_at
JOIN serial_pilot_release_b_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND s.started_at>=a.prepared_at
JOIN serial_pilot_release_b_detail_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
  AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
  AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
  AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
  AND observer.mode=''OBSERVE'' AND observer.observer_attempt_token=a.attempt_token AND observer.round_id=p.round_id
  AND observer.stage_index=p.stage_index AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token
  AND observer.plan_digest=p.plan_digest AND observer.owner_grant_digest=p.owner_grant_digest
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 ('view','serial_pilot_release_b_detail_ledger_prepared_identity','serial_pilot_release_b_detail_ledger_prepared_identity',
  'CREATE VIEW serial_pilot_release_b_detail_ledger_prepared_identity AS
SELECT p.*,d.grant_digest,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at
FROM serial_pilot_release_b_detail_ledger_lineage p
JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=p.operation_token AND d.round_id=p.round_id AND d.stage_index=p.stage_index
JOIN serial_pilot_release_b_detail_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index
  AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)'),
 ('view','serial_pilot_release_b_detail_ledger_retained','serial_pilot_release_b_detail_ledger_retained',
  'CREATE VIEW serial_pilot_release_b_detail_ledger_retained AS
SELECT p.*,journal.state AS ledger_state,m.rowid AS ledger_marker_rowid,
  journal.rowid AS ledger_journal_rowid,evidence.rowid AS ledger_evidence_rowid
FROM serial_pilot_release_b_detail_ledger_prepared_identity p
JOIN stable_recovery_operations applied ON applied.operation_token=p.operation_token AND applied.epoch_id=p.epoch_id
  AND applied.admitted_at=p.admitted_at AND (applied.state=''ADMITTED'' AND applied.verified_at IS NULL
    OR applied.state=''VERIFIED'' AND applied.verified_at>=p.admitted_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
  AND m.marker=p.ledger_reservation_marker AND m.entity_id=p.ledger_entity_id AND m.source_version=1
  AND m.operation_token=p.operation_token AND m.created_at=p.ledger_prepared_at
JOIN stable_projection_writes journal ON journal.spreadsheet_id=p.spreadsheet_id AND journal.entity_type=''EXPENSE''
  AND journal.entity_id=p.ledger_entity_id AND journal.projection=''DETAIL'' AND journal.sheet_id=p.detail_sheet_id
  AND journal.sheet_name=p.detail_sheet_name AND journal.source_version=1 AND journal.source_digest=p.source_digest
  AND journal.operation_token=p.operation_token
  AND ((journal.state=''IN_FLIGHT'' AND journal.updated_at=p.ledger_prepared_at) OR journal.state=''VERIFIED'')
JOIN continuous_ledger_write_evidence evidence ON evidence.spreadsheet_id=p.spreadsheet_id AND evidence.entity_id=p.ledger_entity_id
  AND evidence.projection=''DETAIL'' AND evidence.operation_kind=''CONFIRM''
  AND evidence.sheet_id=p.detail_sheet_id AND evidence.sheet_name=p.detail_sheet_name AND evidence.source_version=1
  AND evidence.operation_token=p.operation_token AND evidence.marker=p.ledger_marker AND evidence.target_row=p.ledger_target_row
  AND evidence.before_rows=p.ledger_before_rows AND evidence.write_mode=p.ledger_write_mode AND evidence.before_digest=p.ledger_before_digest
  AND evidence.payload_digest=p.ledger_payload_digest AND evidence.created_at=p.ledger_prepared_at'),
 ('view','serial_pilot_release_b_detail_ledger_scope','serial_pilot_release_b_detail_ledger_scope',
  'CREATE VIEW serial_pilot_release_b_detail_ledger_scope AS
WITH lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ledger_lineage)
SELECT p.*
FROM lineage p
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
WHERE p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND p.source_version=1 AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid IS NOT
    (SELECT d.ledger_journal_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state=''IN_FLIGHT'')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE'' AND w.projection=''DETAIL''
      AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid IS NOT
    (SELECT d.ledger_evidence_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state=''IN_FLIGHT'')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection=''DETAIL'' AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.rowid IS NOT
    (SELECT d.ledger_marker_rowid FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token AND d.ledger_state=''IN_FLIGHT'')
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.ledger_entity_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_detail_ledger_authority','serial_pilot_release_b_detail_ledger_authority',
  'CREATE VIEW serial_pilot_release_b_detail_ledger_authority AS
SELECT p.*,g.grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_b_detail_ledger_scope p
JOIN serial_pilot_release_b_detail_ledger_grants g ON g.round_id=p.round_id AND g.operation_token=p.operation_token
  AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token AND g.pause_digest=p.pause_digest
  AND g.plan_digest=p.plan_digest AND g.owner_grant_digest=p.owner_grant_digest AND p.pause_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at<=p.lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_grants other
    WHERE (other.operation_token=p.operation_token OR (other.round_id=p.round_id AND other.stage_index=p.stage_index))
      AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_detail_ledger_grant_guard','serial_pilot_release_b_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.operation_token=NEW.operation_token OR (d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index
   AND p.plan_digest=NEW.plan_digest AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token AND p.pause_digest=NEW.pause_digest
   AND p.pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_grant_update','serial_pilot_release_b_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.lease_token<>NEW.lease_token
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.plan_digest<>NEW.plan_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_grant_no_delete','serial_pilot_release_b_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_prepare_guard','serial_pilot_release_b_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR (d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index)
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_authority p WHERE p.round_id=NEW.round_id
   AND p.operation_token=NEW.operation_token AND p.stage_index=NEW.stage_index AND p.grant_digest=NEW.grant_digest
   AND ((NEW.write_mode=''REPLACE'' AND json_extract(NEW.request_body,''$.requests[0].findReplace.range.sheetId'')=p.detail_sheet_id
     AND json_extract(NEW.request_body,''$.requests[0].findReplace.range.startRowIndex'')=NEW.target_row-1
     AND json_extract(NEW.request_body,''$.requests[0].findReplace.range.endRowIndex'')=NEW.target_row
     AND json_extract(NEW.request_body,''$.requests[0].findReplace.range.startColumnIndex'')=25
     AND json_extract(NEW.request_body,''$.requests[0].findReplace.range.endColumnIndex'')=26
     AND json_extract(NEW.request_body,''$.requests[0].findReplace.find'')=NEW.reservation_marker
     AND json_type(NEW.request_body,''$.requests[0].findReplace.replacement'')=''text''
     AND json_type(NEW.request_body,''$.requests[0].findReplace.matchCase'')=''true''
     AND json_type(NEW.request_body,''$.requests[0].findReplace.matchEntireCell'')=''true''
     AND json_type(NEW.request_body,''$.requests[0].findReplace.searchByRegex'')=''false''
     AND json_type(NEW.request_body,''$.requests[0].findReplace.includeFormulas'')=''false''
     AND (SELECT count(*) FROM json_each(NEW.request_body,''$.requests[0]''))=1)
    OR (NEW.write_mode=''APPEND'' AND json_extract(NEW.request_body,''$.requests[0].appendCells.sheetId'')=p.detail_sheet_id
      AND json_extract(NEW.request_body,''$.requests[0].appendCells.fields'')=''userEnteredValue''
      AND json_array_length(NEW.request_body,''$.requests[0].appendCells.rows'')=1
      AND json_array_length(NEW.request_body,''$.requests[0].appendCells.rows[0].values'')=26
      AND json_type(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'')=''text''
      AND (SELECT count(*) FROM json_each(NEW.request_body,''$.requests[0]''))=1)))
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger preparation unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_prepare_apply','serial_pilot_release_b_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_b_detail_ledger_preparations
BEGIN
 INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
   SELECT spreadsheet_id,detail_sheet_id,NEW.reservation_marker,ledger_entity_id,1,operation_token,NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL marker unapplied'') END;
 INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at)
   SELECT spreadsheet_id,''EXPENSE'',ledger_entity_id,''DETAIL'',detail_sheet_id,detail_sheet_name,1,source_digest,operation_token,''IN_FLIGHT'',NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL journal unapplied'') END;
 INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
   source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
   SELECT spreadsheet_id,ledger_entity_id,''DETAIL'',''CONFIRM'',detail_sheet_id,detail_sheet_name,1,operation_token,NEW.marker,
     NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
   FROM serial_pilot_release_b_detail_ledger_prepared_identity WHERE operation_token=NEW.operation_token AND ledger_prepare_token=NEW.prepare_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL evidence unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_detail_ledger_spend_guard','serial_pilot_release_b_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token=NEW.prepare_token OR s.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_authority p WHERE p.operation_token=NEW.operation_token
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token
     AND d.grant_digest=p.grant_digest AND d.ledger_state=''IN_FLIGHT'' AND d.ledger_prepare_token=NEW.prepare_token
     AND d.ledger_request_digest=NEW.request_digest AND d.ledger_prepared_at<=NEW.started_at))
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger spend unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_prepare_no_update','serial_pilot_release_b_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger preparation retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_prepare_no_delete','serial_pilot_release_b_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger preparation retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_spend_no_update','serial_pilot_release_b_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger spend retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ledger_spend_no_delete','serial_pilot_release_b_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL ledger spend retained''); END'),
 ('trigger','serial_pilot_release_b_detail_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection=''DETAIL'' AND NEW.state=''IN_FLIGHT'' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.source_version=1 AND NEW.sheet_id=p.detail_sheet_id
    AND NEW.operation_token=p.operation_token AND NEW.marker=p.ledger_reservation_marker AND NEW.created_at=p.ledger_prepared_at)
 OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
  JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=m.operation_token AND d.reservation_marker=m.marker
  WHERE m.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider marker fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection=''DETAIL'' AND NEW.operation_kind=''CONFIRM'' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_adoption_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_adoption_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type=''EXPENSE''
    AND (NEW.entity_id=b.expense_id OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|'')))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''DAILY'' AND NEW.state=''IN_FLIGHT''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
     JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=b.spreadsheet_id AND m.sheet_id=b.daily_sheet_id
       AND m.entity_id=b.expense_id AND m.source_version=b.source_version AND m.marker=d.marker AND m.operation_token=b.claim_token
     WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
       AND NEW.sheet_id=b.daily_sheet_id AND NEW.sheet_name=g.daily_sheet_name AND NEW.operation_token=b.claim_token
       AND NEW.source_digest=d.source_digest AND NEW.updated_at=d.prepared_at))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''EXPENSE_RAW'' AND NEW.state=''IN_FLIGHT''
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
   JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=p.expense_id AND m.source_version=1
     AND m.operation_token=p.raw_operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_id=p.expense_id AND NEW.source_version=1
     AND NEW.sheet_id=p.raw_sheet_id AND NEW.sheet_name=p.raw_sheet_name AND NEW.operation_token=p.raw_operation_token
     AND NEW.source_digest=p.source_digest AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection=''DETAIL'' AND NEW.state=''IN_FLIGHT'' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_raw_ledger_evidence_fence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_raw_ledger_evidence_fence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id WHERE a.operation_token=NEW.operation_token
    OR (NEW.spreadsheet_id=b.spreadsheet_id AND (NEW.entity_id=b.expense_id
      OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
  JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id WHERE NEW.spreadsheet_id=p.spreadsheet_id
   AND NEW.entity_id=p.expense_id AND NEW.projection=''EXPENSE_RAW'' AND NEW.operation_kind=''CONFIRM'' AND NEW.source_version=1
   AND NEW.sheet_id=p.raw_sheet_id AND NEW.sheet_name=p.raw_sheet_name AND NEW.operation_token=p.raw_operation_token
   AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode
   AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection=''DETAIL'' AND NEW.operation_kind=''CONFIRM'' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B RAW ledger evidence fenced''); END'))
SELECT verified FROM serial_pilot_release_b_detail_pause_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl))
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='continuous_ledger_write_evidence'
    AND name IN ('continuous_ledger_evidence_source','continuous_ledger_evidence_no_update',
      'continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace'))=4;
