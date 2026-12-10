-- Scoped FINAL PAUSE leaves the admitted operation, lease and claim in place.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  predecessor_ready_digest TEXT NOT NULL CHECK(length(predecessor_ready_digest)=64 AND predecessor_ready_digest NOT GLOB '*[^a-f0-9]*'),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_pause_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_lineage AS
WITH predecessor AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_predecessor_keys)
SELECT p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,p.origin_notice_identity,p.epoch_id,
  p.plan_json,p.plan_digest,p.plan_ready_digest,p.item_count,p.source_stage,p.ready_digest AS predecessor_ready_digest,
  p.proof_digest AS predecessor_proof_digest,p.recorded_ready_status AS ready_status,p.recorded_ready_stamp AS ready_stamp,
  n.operation_token,n.admission_token,n.stage_index,n.lease_token,n.lease_until,n.pacing_limit,n.admitted_at,
  raw.before_rows+(raw.write_mode='APPEND') AS raw_rows,
  detail.before_rows+(detail.write_mode='APPEND') AS detail_rows
FROM predecessor p
JOIN serial_pilot_release_b_final_admissions n ON n.round_id=p.round_id AND n.prior_operation_token=p.operation_token
  AND n.prior_ready_digest=p.ready_digest AND n.prior_proof_digest=p.proof_digest AND n.plan_digest=p.plan_digest
  AND n.source_stage=p.source_stage AND n.item_count=p.item_count AND n.prior_lease_token=p.lease_token
  AND n.prior_admitted_at=p.admitted_at AND n.prior_lease_until=p.lease_until AND n.prior_pacing_limit=p.pacing_limit
JOIN serial_pilot_release_b_final_admission_grants ag ON ag.grant_digest=n.grant_digest AND ag.round_id=n.round_id
  AND ag.prior_operation_token=n.prior_operation_token AND ag.owner_grant_digest=p.owner_grant_digest
  AND ag.ready_digest=n.prior_ready_digest AND ag.plan_digest=n.plan_digest AND ag.source_stage=n.source_stage AND ag.item_count=n.item_count
  AND p.cursor_at<=ag.approved_at AND ag.approved_at<=n.admitted_at AND n.admitted_at<ag.expires_at
  AND (ag.revoked_at IS NULL OR n.admitted_at<=ag.revoked_at)
JOIN stable_recovery_operations old ON old.epoch_id=p.epoch_id AND old.operation_token=p.operation_token
  AND old.state='VERIFIED' AND old.admitted_at=p.admitted_at AND old.verified_at=n.admitted_at
JOIN stable_recovery_operations final ON final.epoch_id=p.epoch_id AND final.operation_token=n.operation_token AND final.admitted_at=n.admitted_at
  AND ((final.state='ADMITTED' AND final.verified_at IS NULL) OR (final.state='VERIFIED' AND final.verified_at>=n.admitted_at))
JOIN serial_pilot_release_b_raw_ledger_preparations raw ON raw.round_id=p.round_id
LEFT JOIN serial_pilot_release_b_detail_ledger_preparations detail ON p.source_stage='DETAIL' AND detail.operation_token=p.operation_token
  AND detail.round_id=p.round_id AND detail.stage_index=p.stage_index
WHERE p.source_stage='EXPENSE_RAW' OR detail.operation_token IS NOT NULL;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_retained AS
SELECT p.*
FROM serial_pilot_release_b_final_pause_lineage p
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
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status='PROCESSING' AND other.job_id<>p.job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_final_pause_retained p
JOIN serial_pilot_release_b_final_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.admission_token=p.admission_token
  AND g.predecessor_ready_digest=p.predecessor_ready_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_positive AS
SELECT p.*,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  original.grant_digest AS dispatch_grant_digest,original.external_fence_digest AS dispatch_fence,
  observer.grant_digest AS observation_grant_digest,observer.external_fence_digest AS observer_fence,
  r.observation_digest AS pause_digest,r.verified_at AS pause_verified_at
FROM serial_pilot_release_b_final_pause_lineage p
JOIN serial_pilot_release_b_final_pause_results r ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
  AND r.admission_token=p.admission_token AND r.lease_token=p.lease_token AND r.plan_digest=p.plan_digest
JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_final_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_final_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
  AND original.round_id=p.round_id AND original.owner_grant_digest=p.owner_grant_digest AND original.stage_index=p.stage_index
  AND original.operation_token=p.operation_token AND original.lease_token=p.lease_token AND original.admission_token=p.admission_token
  AND original.plan_digest=p.plan_digest AND original.predecessor_ready_digest=p.predecessor_ready_digest
  AND p.admitted_at<=original.approved_at AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND original.expires_at<=p.lease_until AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_final_pause_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode='OBSERVE'
  AND observer.round_id=p.round_id AND observer.owner_grant_digest=p.owner_grant_digest AND observer.stage_index=p.stage_index
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.admission_token=p.admission_token
  AND observer.plan_digest=p.plan_digest AND observer.predecessor_ready_digest=p.predecessor_ready_digest
  AND observer.observer_attempt_token=a.attempt_token AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at
  AND r.verified_at<observer.expires_at AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admission_token=NEW.admission_token
   AND p.predecessor_ready_digest=NEW.predecessor_ready_digest AND p.admitted_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_spends s
      JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_final_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.admission_token=p.admission_token AND g.predecessor_ready_digest=p.predecessor_ready_digest
        AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.admission_token<>NEW.admission_token
 OR OLD.predecessor_ready_digest<>NEW.predecessor_ready_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_grants
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p WHERE p.round_id=NEW.round_id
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
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p JOIN serial_pilot_release_b_final_pause_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH'
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p JOIN serial_pilot_release_b_final_pause_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_final_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.admission_token=p.admission_token AND original.predecessor_ready_digest=p.predecessor_ready_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode='OBSERVE'
   AND p.admission_token=NEW.admission_token AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_attempts
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_spends
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_spends
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_results
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_results
BEGIN SELECT RAISE(ABORT,'release B FINAL PAUSE evidence retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_b_final_pause_grants','serial_pilot_release_b_final_pause_grants',
  'CREATE TABLE serial_pilot_release_b_final_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  predecessor_ready_digest TEXT NOT NULL CHECK(length(predecessor_ready_digest)=64 AND predecessor_ready_digest NOT GLOB ''*[^a-f0-9]*''),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_b_final_pause_attempts','serial_pilot_release_b_final_pause_attempts',
  'CREATE TABLE serial_pilot_release_b_final_pause_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 ('table','serial_pilot_release_b_final_pause_spends','serial_pilot_release_b_final_pause_spends',
  'CREATE TABLE serial_pilot_release_b_final_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_b_final_pause_results','serial_pilot_release_b_final_pause_results',
  'CREATE TABLE serial_pilot_release_b_final_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 ('view','serial_pilot_release_b_final_pause_lineage','serial_pilot_release_b_final_pause_lineage',
  'CREATE VIEW serial_pilot_release_b_final_pause_lineage AS
WITH predecessor AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_predecessor_keys)
SELECT p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,p.origin_notice_identity,p.epoch_id,
  p.plan_json,p.plan_digest,p.plan_ready_digest,p.item_count,p.source_stage,p.ready_digest AS predecessor_ready_digest,
  p.proof_digest AS predecessor_proof_digest,p.recorded_ready_status AS ready_status,p.recorded_ready_stamp AS ready_stamp,
  n.operation_token,n.admission_token,n.stage_index,n.lease_token,n.lease_until,n.pacing_limit,n.admitted_at,
  raw.before_rows+(raw.write_mode=''APPEND'') AS raw_rows,
  detail.before_rows+(detail.write_mode=''APPEND'') AS detail_rows
FROM predecessor p
JOIN serial_pilot_release_b_final_admissions n ON n.round_id=p.round_id AND n.prior_operation_token=p.operation_token
  AND n.prior_ready_digest=p.ready_digest AND n.prior_proof_digest=p.proof_digest AND n.plan_digest=p.plan_digest
  AND n.source_stage=p.source_stage AND n.item_count=p.item_count AND n.prior_lease_token=p.lease_token
  AND n.prior_admitted_at=p.admitted_at AND n.prior_lease_until=p.lease_until AND n.prior_pacing_limit=p.pacing_limit
JOIN serial_pilot_release_b_final_admission_grants ag ON ag.grant_digest=n.grant_digest AND ag.round_id=n.round_id
  AND ag.prior_operation_token=n.prior_operation_token AND ag.owner_grant_digest=p.owner_grant_digest
  AND ag.ready_digest=n.prior_ready_digest AND ag.plan_digest=n.plan_digest AND ag.source_stage=n.source_stage AND ag.item_count=n.item_count
  AND p.cursor_at<=ag.approved_at AND ag.approved_at<=n.admitted_at AND n.admitted_at<ag.expires_at
  AND (ag.revoked_at IS NULL OR n.admitted_at<=ag.revoked_at)
JOIN stable_recovery_operations old ON old.epoch_id=p.epoch_id AND old.operation_token=p.operation_token
  AND old.state=''VERIFIED'' AND old.admitted_at=p.admitted_at AND old.verified_at=n.admitted_at
JOIN stable_recovery_operations final ON final.epoch_id=p.epoch_id AND final.operation_token=n.operation_token AND final.admitted_at=n.admitted_at
  AND ((final.state=''ADMITTED'' AND final.verified_at IS NULL) OR (final.state=''VERIFIED'' AND final.verified_at>=n.admitted_at))
JOIN serial_pilot_release_b_raw_ledger_preparations raw ON raw.round_id=p.round_id
LEFT JOIN serial_pilot_release_b_detail_ledger_preparations detail ON p.source_stage=''DETAIL'' AND detail.operation_token=p.operation_token
  AND detail.round_id=p.round_id AND detail.stage_index=p.stage_index
WHERE p.source_stage=''EXPENSE_RAW'' OR detail.operation_token IS NOT NULL'),
 ('view','serial_pilot_release_b_final_pause_retained','serial_pilot_release_b_final_pause_retained',
  'CREATE VIEW serial_pilot_release_b_final_pause_retained AS
SELECT p.*
FROM serial_pilot_release_b_final_pause_lineage p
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
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status=''PROCESSING'' AND other.job_id<>p.job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_final_pause_authority','serial_pilot_release_b_final_pause_authority',
  'CREATE VIEW serial_pilot_release_b_final_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_final_pause_retained p
JOIN serial_pilot_release_b_final_pause_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.admission_token=p.admission_token
  AND g.predecessor_ready_digest=p.predecessor_ready_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_final_pause_positive','serial_pilot_release_b_final_pause_positive',
  'CREATE VIEW serial_pilot_release_b_final_pause_positive AS
SELECT p.*,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  original.grant_digest AS dispatch_grant_digest,original.external_fence_digest AS dispatch_fence,
  observer.grant_digest AS observation_grant_digest,observer.external_fence_digest AS observer_fence,
  r.observation_digest AS pause_digest,r.verified_at AS pause_verified_at
FROM serial_pilot_release_b_final_pause_lineage p
JOIN serial_pilot_release_b_final_pause_results r ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
  AND r.admission_token=p.admission_token AND r.lease_token=p.lease_token AND r.plan_digest=p.plan_digest
JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_final_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_final_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
  AND original.round_id=p.round_id AND original.owner_grant_digest=p.owner_grant_digest AND original.stage_index=p.stage_index
  AND original.operation_token=p.operation_token AND original.lease_token=p.lease_token AND original.admission_token=p.admission_token
  AND original.plan_digest=p.plan_digest AND original.predecessor_ready_digest=p.predecessor_ready_digest
  AND p.admitted_at<=original.approved_at AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND original.expires_at<=p.lease_until AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_final_pause_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode=''OBSERVE''
  AND observer.round_id=p.round_id AND observer.owner_grant_digest=p.owner_grant_digest AND observer.stage_index=p.stage_index
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.admission_token=p.admission_token
  AND observer.plan_digest=p.plan_digest AND observer.predecessor_ready_digest=p.predecessor_ready_digest
  AND observer.observer_attempt_token=a.attempt_token AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at
  AND r.verified_at<observer.expires_at AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 ('trigger','serial_pilot_release_b_final_pause_grant_guard','serial_pilot_release_b_final_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_retained p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admission_token=NEW.admission_token
   AND p.predecessor_ready_digest=NEW.predecessor_ready_digest AND p.admitted_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_spends s
      JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_final_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode=''DISPATCH''
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.admission_token=p.admission_token AND g.predecessor_ready_digest=p.predecessor_ready_digest
        AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_b_final_pause_grant_update','serial_pilot_release_b_final_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.admission_token<>NEW.admission_token
 OR OLD.predecessor_ready_digest<>NEW.predecessor_ready_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_grant_no_delete','serial_pilot_release_b_final_pause_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_grants
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_attempt_guard','serial_pilot_release_b_final_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p WHERE p.round_id=NEW.round_id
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
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_final_pause_spend_guard','serial_pilot_release_b_final_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p JOIN serial_pilot_release_b_final_pause_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH''
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_b_final_pause_result_guard','serial_pilot_release_b_final_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_result_guard
BEFORE INSERT ON serial_pilot_release_b_final_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p JOIN serial_pilot_release_b_final_pause_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_final_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_final_pause_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.admission_token=p.admission_token AND original.predecessor_ready_digest=p.predecessor_ready_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode=''OBSERVE''
   AND p.admission_token=NEW.admission_token AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest
   AND p.pause_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_b_final_pause_attempt_no_update','serial_pilot_release_b_final_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_attempt_no_delete','serial_pilot_release_b_final_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_attempts
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_spend_no_update','serial_pilot_release_b_final_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_spends
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_spend_no_delete','serial_pilot_release_b_final_pause_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_spends
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_result_no_update','serial_pilot_release_b_final_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_pause_results
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_pause_result_no_delete','serial_pilot_release_b_final_pause_results',
  'CREATE TRIGGER serial_pilot_release_b_final_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_pause_results
BEGIN SELECT RAISE(ABORT,''release B FINAL PAUSE evidence retained''); END')
)
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_pause_integrity AS
SELECT verified FROM serial_pilot_release_b_final_admission_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_catalogue);
