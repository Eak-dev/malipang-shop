-- A positive RAW PAUSE receipt keeps the exact 0082 job, claim and lease unchanged.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  admission_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_grants(grant_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_raw_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_pause_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_admissions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_pause_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_pause_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_pause_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_pause_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

-- The acquisition grant is historical here. Stage authority comes from a new grant.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_pause_retained AS
SELECT p.*,a.grant_digest AS admission_grant_digest,a.operation_token AS raw_operation_token,
  a.lease_token AS raw_lease_token,a.admitted_at AS raw_admitted_at,a.lease_until AS raw_lease_until
FROM serial_pilot_release_b_raw_predecessor p
JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=p.round_id AND a.stage_index=0
JOIN serial_pilot_release_b_raw_grants prior ON prior.grant_digest=a.grant_digest AND prior.round_id=a.round_id
  AND prior.job_id=p.job_id AND prior.ready_digest=p.ready_digest
  AND a.admitted_at>=prior.approved_at AND a.admitted_at<prior.expires_at
  AND (prior.revoked_at IS NULL OR a.admitted_at<=prior.revoked_at)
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
  AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=a.operation_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=a.admitted_at
JOIN stable_recovery_operations o ON o.operation_token=a.operation_token AND o.epoch_id=p.epoch_id
  AND o.state='ADMITTED' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pacing ON pacing.spreadsheet_id=p.spreadsheet_id
  AND pacing.last_admission_ms=CAST(round(unixepoch(a.admitted_at,'subsec')*1000) AS INTEGER)
  AND pacing.window_minute=CAST(unixepoch(a.admitted_at)/60 AS INTEGER) AND pacing.reserved_units BETWEEN 52 AND a.pacing_limit
WHERE a.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.source_version=1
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
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid<>p.projection_rowid AND
    (w.operation_token IN (p.claim_token,a.operation_token) OR (w.entity_type='EXPENSE' AND
      (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>p.marker_rowid
    AND (m.operation_token IN (p.claim_token,a.operation_token) OR m.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>p.evidence_rowid
    AND (w.operation_token IN (p.claim_token,a.operation_token) OR w.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token IN (p.claim_token,a.operation_token)
    OR w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token IN (p.claim_token,a.operation_token) OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.epoch_id=p.epoch_id OR w.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=p.expense_id)
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_raw_pause_retained p
JOIN serial_pilot_release_b_raw_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.admission_grant_digest=p.admission_grant_digest AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at<=p.raw_lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.admission_grant_digest=NEW.admission_grant_digest
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token
   AND p.raw_admitted_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_results WHERE round_id=p.round_id)
   AND ((NEW.mode='DISPATCH' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts WHERE round_id=p.round_id))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s
      WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.admission_grant_digest<>NEW.admission_grant_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_grants
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p WHERE p.round_id=NEW.round_id
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.pause_stamp<>p.ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find',p.ready_status,'replacement','พักแก้ไฟล์','matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.ready_stamp,'replacement',NEW.pause_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p JOIN serial_pilot_release_b_raw_pause_attempts a
   ON a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest WHERE p.round_id=NEW.round_id AND p.mode='DISPATCH'
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p JOIN serial_pilot_release_b_raw_pause_spends s
   ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token WHERE p.round_id=NEW.round_id AND p.mode='OBSERVE'
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_spends
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_spends
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_results
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_results
BEGIN SELECT RAISE(ABORT,'release B RAW PAUSE evidence retained'); END;

-- Pin the installed scope predicates, authorization and immutable evidence guards.
-- SQLite stores definitions without IF NOT EXISTS. Normalize the whitespace
-- on both sides so the pinned Wrangler parser can apply these same statements.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_pause_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_raw_pause_retained','serial_pilot_release_b_raw_pause_retained',
  'CREATE VIEW serial_pilot_release_b_raw_pause_retained AS
SELECT p.*,a.grant_digest AS admission_grant_digest,a.operation_token AS raw_operation_token,
  a.lease_token AS raw_lease_token,a.admitted_at AS raw_admitted_at,a.lease_until AS raw_lease_until
FROM serial_pilot_release_b_raw_predecessor p
JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=p.round_id AND a.stage_index=0
JOIN serial_pilot_release_b_raw_grants prior ON prior.grant_digest=a.grant_digest AND prior.round_id=a.round_id
  AND prior.job_id=p.job_id AND prior.ready_digest=p.ready_digest
  AND a.admitted_at>=prior.approved_at AND a.admitted_at<prior.expires_at
  AND (prior.revoked_at IS NULL OR a.admitted_at<=prior.revoked_at)
JOIN serial_pilot_rounds round ON round.round_id=p.round_id AND round.state=''OPEN''
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.spreadsheet_id=p.spreadsheet_id
  AND scope.fingerprint=p.incident_fingerprint AND scope.source_revision=p.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state=''ACTIVE''
JOIN expense_events expense ON expense.expense_id=p.expense_id AND expense.version=1 AND expense.status=''CONFIRMED''
  AND date(expense.transaction_date,''+0 days'')=expense.transaction_date AND substr(expense.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=p.spreadsheet_id AND cutover.state=''ACTIVE''
  AND cutover.legacy_sheet_id=p.notice_sheet_id AND cutover.legacy_sheet_name=p.notice_sheet_name
  AND cutover.continuous_sheet_id=p.daily_sheet_id AND cutover.continuous_sheet_name=p.daily_sheet_name
  AND cutover.raw_sheet_id=p.raw_sheet_id AND cutover.raw_sheet_name=p.raw_sheet_name
  AND cutover.detail_sheet_id=p.detail_sheet_id AND cutover.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs epoch ON epoch.epoch_id=p.epoch_id AND epoch.state=''ARMED''
  AND epoch.spreadsheet_id=p.spreadsheet_id AND epoch.target_type=''EXPENSE'' AND epoch.target_key=p.expense_id AND epoch.target_version=1
JOIN continuous_normal_recovery_admissions normal ON normal.epoch_id=epoch.epoch_id AND normal.spreadsheet_id=epoch.spreadsheet_id
  AND normal.expense_id=epoch.target_key AND normal.source_version=epoch.target_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.expense_id AND j.entity_version=1
  AND j.trace_id=p.trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=a.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=a.admitted_at
JOIN stable_recovery_operations o ON o.operation_token=a.operation_token AND o.epoch_id=p.epoch_id
  AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pacing ON pacing.spreadsheet_id=p.spreadsheet_id
  AND pacing.last_admission_ms=CAST(round(unixepoch(a.admitted_at,''subsec'')*1000) AS INTEGER)
  AND pacing.window_minute=CAST(unixepoch(a.admitted_at)/60 AS INTEGER) AND pacing.reserved_units BETWEEN 52 AND a.pacing_limit
WHERE a.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND p.source_version=1
  AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources s WHERE s.entity_type=''EXPENSE'' AND s.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type=''EXPENSE'' AND j.entity_key=p.expense_id AND j.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE'' AND
    (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.expense_id
    OR substr(j.entity_key,1,length(p.expense_id)+1)=p.expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid<>p.projection_rowid AND
    (w.operation_token IN (p.claim_token,a.operation_token) OR (w.entity_type=''EXPENSE'' AND
      (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>p.marker_rowid
    AND (m.operation_token IN (p.claim_token,a.operation_token) OR m.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>p.evidence_rowid
    AND (w.operation_token IN (p.claim_token,a.operation_token) OR w.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token IN (p.claim_token,a.operation_token)
    OR w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token IN (p.claim_token,a.operation_token) OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.epoch_id=p.epoch_id OR w.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=p.expense_id)
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_raw_pause_authority','serial_pilot_release_b_raw_pause_authority',
  'CREATE VIEW serial_pilot_release_b_raw_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_raw_pause_retained p
JOIN serial_pilot_release_b_raw_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.admission_grant_digest=p.admission_grant_digest AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at<=p.raw_lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_raw_pause_grant_guard','serial_pilot_release_b_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.admission_grant_digest=NEW.admission_grant_digest
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token
   AND p.raw_admitted_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_results WHERE round_id=p.round_id)
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts WHERE round_id=p.round_id))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s
      WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_grant_update','serial_pilot_release_b_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.admission_grant_digest<>NEW.admission_grant_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_grant_no_delete','serial_pilot_release_b_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_grants
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_attempt_guard','serial_pilot_release_b_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p WHERE p.round_id=NEW.round_id
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.pause_stamp<>p.ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_spend_guard','serial_pilot_release_b_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p JOIN serial_pilot_release_b_raw_pause_attempts a
   ON a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest WHERE p.round_id=NEW.round_id AND p.mode=''DISPATCH''
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_result_guard','serial_pilot_release_b_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_raw_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_authority p JOIN serial_pilot_release_b_raw_pause_spends s
   ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token WHERE p.round_id=NEW.round_id AND p.mode=''OBSERVE''
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_attempt_no_update','serial_pilot_release_b_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_attempt_no_delete','serial_pilot_release_b_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_spend_no_update','serial_pilot_release_b_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_spend_no_delete','serial_pilot_release_b_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_result_no_update','serial_pilot_release_b_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_pause_result_no_delete','serial_pilot_release_b_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release B RAW PAUSE evidence retained''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL
  SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
)
SELECT verified FROM serial_pilot_release_b_raw_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));
