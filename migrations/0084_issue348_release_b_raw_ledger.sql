-- Canonical EXPENSE_RAW preparation and one-use dispatch for the retained B PAUSE.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_pause_results(round_id),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_admissions(lease_token),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ledger_preparations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_pause_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ledger_grants(grant_digest),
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
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ledger_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_ledger_preparations(round_id),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

-- Permanent PAUSE lineage is separate from current RAW authority.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ledger_lineage AS
SELECT p.*,a.grant_digest AS admission_grant_digest,a.operation_token AS raw_operation_token,
  a.lease_token AS raw_lease_token,a.admitted_at AS raw_admitted_at,a.lease_until AS raw_lease_until,a.pacing_limit,
  r.observation_digest AS pause_digest,r.verified_at AS pause_verified_at,pause.pause_stamp
FROM serial_pilot_release_b_raw_predecessor p
JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=p.round_id AND a.stage_index=0
JOIN serial_pilot_release_b_raw_grants prior ON prior.grant_digest=a.grant_digest AND prior.round_id=a.round_id
  AND prior.job_id=p.job_id AND prior.ready_digest=p.ready_digest
  AND a.admitted_at>=prior.approved_at AND a.admitted_at<prior.expires_at
  AND (prior.revoked_at IS NULL OR a.admitted_at<=prior.revoked_at)
JOIN serial_pilot_release_b_raw_pause_results r ON r.round_id=a.round_id AND r.verified_at>=a.admitted_at
JOIN serial_pilot_release_b_raw_pause_attempts pause ON pause.round_id=r.round_id AND pause.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_raw_pause_spends spend ON spend.round_id=r.round_id AND spend.attempt_token=r.attempt_token
  AND spend.dispatch_token=r.dispatch_token AND spend.request_digest=pause.request_digest AND spend.started_at<=r.verified_at
JOIN serial_pilot_release_b_raw_pause_grants writer ON writer.grant_digest=pause.grant_digest AND writer.round_id=r.round_id
  AND writer.mode='DISPATCH' AND writer.owner_grant_digest=p.owner_grant_digest AND writer.admission_grant_digest=a.grant_digest
  AND writer.operation_token=a.operation_token AND writer.lease_token=a.lease_token
  AND writer.approved_at<=spend.started_at AND spend.started_at<writer.expires_at
  AND (writer.revoked_at IS NULL OR spend.started_at<=writer.revoked_at)
JOIN serial_pilot_release_b_raw_pause_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.round_id=r.round_id
  AND observer.mode='OBSERVE' AND observer.observer_attempt_token=r.attempt_token AND observer.owner_grant_digest=p.owner_grant_digest
  AND observer.admission_grant_digest=a.grant_digest AND observer.operation_token=a.operation_token AND observer.lease_token=a.lease_token
  AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ledger_retained AS
SELECT p.*,d.grant_digest,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,journal.state AS ledger_state,
  m.rowid AS ledger_marker_rowid,journal.rowid AS ledger_journal_rowid,evidence.rowid AS ledger_evidence_rowid
FROM serial_pilot_release_b_raw_ledger_lineage p
JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
JOIN serial_pilot_release_b_raw_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=d.round_id
  AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token AND g.pause_digest=p.pause_digest
  AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)
JOIN stable_recovery_operations applied ON applied.operation_token=p.raw_operation_token AND applied.epoch_id=p.epoch_id
  AND applied.admitted_at=p.raw_admitted_at AND (applied.state='ADMITTED' AND applied.verified_at IS NULL
    OR applied.state='VERIFIED' AND applied.verified_at>=p.raw_admitted_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=p.expense_id AND m.source_version=1
  AND m.operation_token=p.raw_operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes journal ON journal.spreadsheet_id=p.spreadsheet_id AND journal.entity_type='EXPENSE'
  AND journal.entity_id=p.expense_id AND journal.projection='EXPENSE_RAW' AND journal.sheet_id=p.raw_sheet_id
  AND journal.sheet_name=p.raw_sheet_name AND journal.source_version=1 AND journal.source_digest=p.source_digest
  AND journal.operation_token=p.raw_operation_token
  AND ((journal.state='IN_FLIGHT' AND journal.updated_at=d.prepared_at) OR journal.state='VERIFIED')
JOIN continuous_ledger_write_evidence evidence ON evidence.spreadsheet_id=p.spreadsheet_id AND evidence.entity_id=p.expense_id
  AND evidence.projection='EXPENSE_RAW' AND evidence.operation_kind='CONFIRM'
  AND evidence.sheet_id=p.raw_sheet_id AND evidence.sheet_name=p.raw_sheet_name AND evidence.source_version=1
  AND evidence.operation_token=p.raw_operation_token AND evidence.marker=d.marker AND evidence.target_row=d.target_row
  AND evidence.before_rows=d.before_rows AND evidence.write_mode=d.write_mode AND evidence.before_digest=d.before_digest
  AND evidence.payload_digest=d.payload_digest AND evidence.created_at=d.prepared_at;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ledger_authority AS
SELECT p.*,g.grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_b_raw_ledger_lineage p
JOIN serial_pilot_release_b_raw_ledger_grants g ON g.round_id=p.round_id AND g.operation_token=p.raw_operation_token
  AND g.lease_token=p.raw_lease_token AND g.pause_digest=p.pause_digest
JOIN serial_pilot_rounds round ON round.round_id=p.round_id AND round.state='OPEN'
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.spreadsheet_id=p.spreadsheet_id
  AND scope.fingerprint=p.incident_fingerprint AND scope.source_revision=p.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state='ACTIVE'
JOIN expense_events expense ON expense.expense_id=p.expense_id AND expense.version=1 AND expense.status='CONFIRMED'
  AND date(expense.transaction_date,'+0 days')=expense.transaction_date AND substr(expense.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=p.spreadsheet_id AND cutover.state='ACTIVE'
  AND cutover.legacy_sheet_id=p.notice_sheet_id AND cutover.legacy_sheet_name=p.notice_sheet_name
  AND cutover.continuous_sheet_id=p.daily_sheet_id AND cutover.continuous_sheet_name=p.daily_sheet_name
  AND cutover.raw_sheet_id=p.raw_sheet_id AND cutover.raw_sheet_name=p.raw_sheet_name
  AND cutover.detail_sheet_id=p.detail_sheet_id AND cutover.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs epoch ON epoch.epoch_id=p.epoch_id AND epoch.state='ARMED'
  AND epoch.spreadsheet_id=p.spreadsheet_id AND epoch.target_type='EXPENSE' AND epoch.target_key=p.expense_id AND epoch.target_version=1
JOIN continuous_normal_recovery_admissions normal ON normal.epoch_id=epoch.epoch_id AND normal.spreadsheet_id=epoch.spreadsheet_id
  AND normal.expense_id=epoch.target_key AND normal.source_version=epoch.target_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version=1
  AND j.trace_id=p.trace_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until AND j.updated_at=p.raw_admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.raw_admitted_at
JOIN stable_recovery_operations o ON o.operation_token=p.raw_operation_token AND o.epoch_id=p.epoch_id
  AND o.state='ADMITTED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pacing ON pacing.spreadsheet_id=p.spreadsheet_id
  AND pacing.last_admission_ms=CAST(round(unixepoch(p.raw_admitted_at,'subsec')*1000) AS INTEGER)
  AND pacing.window_minute=CAST(unixepoch(p.raw_admitted_at)/60 AS INTEGER) AND pacing.reserved_units BETWEEN 52 AND p.pacing_limit
LEFT JOIN serial_pilot_release_b_raw_ledger_retained d ON d.round_id=p.round_id AND d.grant_digest=g.grant_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at<=p.raw_lease_until
  AND (SELECT count(*) FROM serial_pilot_release_b_raw_ledger_grants active WHERE active.round_id=g.round_id
    AND active.revoked_at IS NULL AND active.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND active.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))=1
  AND p.raw_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.source_version=1
  AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources s WHERE s.entity_type='EXPENSE' AND s.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE' AND
    (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.expense_id
    OR substr(j.entity_key,1,length(p.expense_id)+1)=p.expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid<>p.projection_rowid
    AND w.rowid IS NOT d.ledger_journal_rowid AND
    (w.operation_token IN (p.claim_token,p.raw_operation_token) OR (w.entity_type='EXPENSE' AND
      (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>p.marker_rowid
    AND m.rowid IS NOT d.ledger_marker_rowid
    AND (m.operation_token IN (p.claim_token,p.raw_operation_token) OR m.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>p.evidence_rowid
    AND (w.operation_token IN (p.claim_token,p.raw_operation_token) OR w.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid IS NOT d.ledger_evidence_rowid
    AND (w.operation_token IN (p.claim_token,p.raw_operation_token) OR w.entity_id=p.expense_id
      OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token IN (p.claim_token,p.raw_operation_token) OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.epoch_id=p.epoch_id OR w.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=p.expense_id)
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_preparations d WHERE d.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p WHERE p.round_id=NEW.round_id
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token AND p.pause_digest=NEW.pause_digest
   AND p.pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until)
BEGIN SELECT RAISE(ABORT,'release B RAW ledger grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.lease_token<>NEW.lease_token
 OR OLD.operation_token<>NEW.operation_token OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B RAW ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ledger_grants
BEGIN SELECT RAISE(ABORT,'release B RAW ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ledger_preparations
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.round_id=NEW.round_id
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_authority p WHERE p.round_id=NEW.round_id
   AND p.grant_digest=NEW.grant_digest
   AND ((NEW.write_mode='REPLACE' AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.sheetId')=p.raw_sheet_id
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.startRowIndex')=NEW.target_row-1
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.endRowIndex')=NEW.target_row
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.startColumnIndex')=25
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.range.endColumnIndex')=26
     AND json_extract(NEW.request_body,'$.requests[0].findReplace.find')=NEW.reservation_marker)
    OR (NEW.write_mode='APPEND' AND json_extract(NEW.request_body,'$.requests[0].appendCells.sheetId')=p.raw_sheet_id
      AND json_array_length(NEW.request_body,'$.requests[0].appendCells.rows')=1)))
BEGIN SELECT RAISE(ABORT,'release B RAW ledger preparation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_b_raw_ledger_preparations
BEGIN
 INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
   SELECT spreadsheet_id,raw_sheet_id,NEW.reservation_marker,expense_id,1,raw_operation_token,NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW marker unapplied') END;
 INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at)
   SELECT spreadsheet_id,'EXPENSE',expense_id,'EXPENSE_RAW',raw_sheet_id,raw_sheet_name,1,source_digest,raw_operation_token,'IN_FLIGHT',NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW journal unapplied') END;
 INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
   source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
   SELECT spreadsheet_id,expense_id,'EXPENSE_RAW','CONFIRM',raw_sheet_id,raw_sheet_name,1,raw_operation_token,NEW.marker,
     NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW evidence unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ledger_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.prepare_token=NEW.prepare_token OR s.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_authority p WHERE p.round_id=NEW.round_id
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_retained d WHERE d.round_id=p.round_id
     AND d.grant_digest=p.grant_digest AND d.ledger_state='IN_FLIGHT' AND d.ledger_prepare_token=NEW.prepare_token
     AND d.ledger_request_digest=NEW.request_digest AND d.ledger_prepared_at<=NEW.started_at))
BEGIN SELECT RAISE(ABORT,'release B RAW ledger spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release B RAW ledger preparation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release B RAW ledger preparation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,'release B RAW ledger spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,'release B RAW ledger spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ledger_evidence_fence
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
BEGIN SELECT RAISE(ABORT,'release B RAW ledger evidence fenced'); END;

-- Extend only the exact canonical RAW insert. Existing DAILY and C fences still apply.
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
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_daily_marker_fence;
CREATE TRIGGER serial_pilot_release_b_daily_marker_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND b.expense_id=NEW.entity_id)
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid
    AND (m.operation_token=b.claim_token OR (m.spreadsheet_id=b.spreadsheet_id AND m.entity_id=b.expense_id))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
  WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
    AND NEW.sheet_id=b.daily_sheet_id AND NEW.operation_token=b.claim_token AND NEW.marker=d.marker AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
  JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_id=p.expense_id AND NEW.source_version=1
    AND NEW.sheet_id=p.raw_sheet_id AND NEW.operation_token=p.raw_operation_token
    AND NEW.marker=d.reservation_marker AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DAILY marker fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_raw_no_projection;
CREATE TRIGGER serial_pilot_release_b_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=NEW.operation_token)
 AND NOT (NEW.entity_type='EXPENSE' AND NEW.projection='EXPENSE_RAW' AND NEW.state='IN_FLIGHT'
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
   JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=p.expense_id AND m.source_version=1
     AND m.operation_token=p.raw_operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_id=p.expense_id AND NEW.source_version=1
     AND NEW.sheet_id=p.raw_sheet_id AND NEW.sheet_name=p.raw_sheet_name AND NEW.operation_token=p.raw_operation_token
     AND NEW.source_digest=p.source_digest AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,'release B RAW provider journal fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_raw_no_marker;
CREATE TRIGGER serial_pilot_release_b_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_lineage p
  JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_id=p.expense_id AND NEW.source_version=1
    AND NEW.sheet_id=p.raw_sheet_id AND NEW.operation_token=p.raw_operation_token
    AND NEW.marker=d.reservation_marker AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release B RAW provider marker fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ledger_integrity AS
WITH guards(name,subject) AS (VALUES
  ('serial_pilot_release_b_raw_ledger_grant_guard','serial_pilot_release_b_raw_ledger_grants'),
  ('serial_pilot_release_b_raw_ledger_grant_update','serial_pilot_release_b_raw_ledger_grants'),
  ('serial_pilot_release_b_raw_ledger_grant_no_delete','serial_pilot_release_b_raw_ledger_grants'),
  ('serial_pilot_release_b_raw_ledger_prepare_guard','serial_pilot_release_b_raw_ledger_preparations'),
  ('serial_pilot_release_b_raw_ledger_prepare_no_update','serial_pilot_release_b_raw_ledger_preparations'),
  ('serial_pilot_release_b_raw_ledger_prepare_no_delete','serial_pilot_release_b_raw_ledger_preparations'),
  ('serial_pilot_release_b_raw_ledger_spend_guard','serial_pilot_release_b_raw_ledger_spends'),
  ('serial_pilot_release_b_raw_ledger_spend_no_update','serial_pilot_release_b_raw_ledger_spends'),
  ('serial_pilot_release_b_raw_ledger_spend_no_delete','serial_pilot_release_b_raw_ledger_spends'),
  ('serial_pilot_release_b_raw_ledger_evidence_fence','continuous_ledger_write_evidence')
), fences(name,subject) AS (VALUES
  ('serial_pilot_release_b_adoption_no_projection','stable_projection_writes'),
  ('serial_pilot_release_b_daily_marker_fence','atomic_daily_marker_reservations'),
  ('serial_pilot_release_b_raw_no_projection','stable_projection_writes'),
  ('serial_pilot_release_b_raw_no_marker','atomic_daily_marker_reservations')
)
SELECT verified FROM serial_pilot_release_b_raw_pause_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='view' AND name IN (
  'serial_pilot_release_b_raw_ledger_lineage','serial_pilot_release_b_raw_ledger_retained',
  'serial_pilot_release_b_raw_ledger_authority'))=3
 AND NOT EXISTS(SELECT 1 FROM guards g WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=g.name AND s.tbl_name=g.subject))
 AND NOT EXISTS(SELECT 1 FROM fences f WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=f.name AND s.tbl_name=f.subject AND instr(s.sql,'serial_pilot_release_b_raw_ledger_preparations')>0))
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='serial_pilot_release_b_raw_ledger_preparations'
   AND name='serial_pilot_release_b_raw_ledger_prepare_apply' AND sql='CREATE TRIGGER serial_pilot_release_b_raw_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_b_raw_ledger_preparations
BEGIN
 INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
   SELECT spreadsheet_id,raw_sheet_id,NEW.reservation_marker,expense_id,1,raw_operation_token,NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW marker unapplied'') END;
 INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at)
   SELECT spreadsheet_id,''EXPENSE'',expense_id,''EXPENSE_RAW'',raw_sheet_id,raw_sheet_name,1,source_digest,raw_operation_token,''IN_FLIGHT'',NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW journal unapplied'') END;
 INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
   source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
   SELECT spreadsheet_id,expense_id,''EXPENSE_RAW'',''CONFIRM'',raw_sheet_id,raw_sheet_name,1,raw_operation_token,NEW.marker,
     NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
   FROM serial_pilot_release_b_raw_ledger_lineage WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW evidence unapplied'') END;
END');
