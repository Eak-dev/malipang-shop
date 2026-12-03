-- Close only the original positively observed FINAL operation.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_close_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  final_seal_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_proofs(seal_token),
  final_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_final_proofs(proof_digest),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_close_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_close_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_close_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_closes (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_close_spends(operation_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  final_seal_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proofs(seal_token),
  final_proof_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proofs(proof_digest),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_grants(grant_digest),
  close_token TEXT NOT NULL UNIQUE CHECK(length(close_token)=36 AND close_token NOT IN (operation_token,admission_token,final_seal_token)),
  close_digest TEXT NOT NULL UNIQUE CHECK(length(close_digest)=64 AND close_digest NOT GLOB '*[^a-f0-9]*'),
  closed_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',closed_at) IS closed_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_scope AS
SELECT p.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
  THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_b_final_proof_lineage p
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
  AND (SELECT count(*) FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))=p.item_count+2
  AND (SELECT count(*) FROM continuous_ledger_write_evidence e WHERE e.spreadsheet_id=p.spreadsheet_id
    AND (e.entity_id=p.expense_id OR substr(e.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))=p.item_count+1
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

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_authority AS
SELECT p.*,g.grant_digest AS close_grant_digest,g.worker_version AS close_worker,g.reader_digest AS close_reader,
  g.external_fence_digest AS close_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_final_close_scope p
JOIN serial_pilot_release_b_final_close_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.admission_token=p.admission_token
  AND g.final_seal_token=p.seal_token AND g.final_proof_digest=p.proof_digest AND g.pause_digest=p.pause_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE p.final_verified_at<=g.approved_at AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_lineage AS
SELECT p.*,r.close_token,r.close_digest,r.closed_at,a.ready_status AS recorded_ready_status,a.ready_stamp AS recorded_ready_stamp,
  a.attempt_token AS ready_attempt_token,s.dispatch_token AS ready_dispatch_token,a.request_digest AS ready_request_digest,
  a.request_body AS ready_request_body,original.grant_digest AS close_dispatch_grant_digest,
  original.external_fence_digest AS close_dispatch_fence,observer.grant_digest AS close_observer_grant_digest,
  observer.worker_version AS close_observer_worker,observer.external_fence_digest AS close_observer_fence
FROM serial_pilot_release_b_final_proof_lineage p
JOIN serial_pilot_release_b_final_closes r ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
  AND r.admission_token=p.admission_token AND r.lease_token=p.lease_token
  AND r.final_seal_token=p.seal_token AND r.final_proof_digest=p.proof_digest
JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_final_close_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_final_close_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
  AND original.round_id=p.round_id AND original.owner_grant_digest=p.owner_grant_digest AND original.stage_index=p.stage_index
  AND original.operation_token=p.operation_token AND original.lease_token=p.lease_token AND original.admission_token=p.admission_token
  AND original.plan_digest=p.plan_digest AND original.final_seal_token=p.seal_token AND original.final_proof_digest=p.proof_digest AND original.pause_digest=p.pause_digest
  AND p.final_verified_at<=original.approved_at AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND original.expires_at<=p.lease_until AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_final_close_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode='OBSERVE'
  AND observer.round_id=p.round_id AND observer.owner_grant_digest=p.owner_grant_digest AND observer.stage_index=p.stage_index
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.admission_token=p.admission_token
  AND observer.plan_digest=p.plan_digest AND observer.final_seal_token=p.seal_token AND observer.final_proof_digest=p.proof_digest AND observer.pause_digest=p.pause_digest
  AND observer.observer_attempt_token=a.attempt_token AND s.started_at<=observer.approved_at AND observer.approved_at<=r.closed_at
  AND r.closed_at<observer.expires_at AND (observer.revoked_at IS NULL OR r.closed_at<=observer.revoked_at)
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state='VERIFIED' AND o.admitted_at=p.admitted_at AND o.verified_at=r.closed_at
JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type='EXPENSE'
  AND e.target_key=p.expense_id AND e.target_version=p.source_version AND e.state='COMPLETE' AND e.updated_at=r.closed_at
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status='COMPLETED' AND j.attempt_count=p.stage_index+2 AND j.updated_at=r.closed_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
WHERE NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=p.operation_token);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admission_token=NEW.admission_token
   AND p.seal_token=NEW.final_seal_token AND p.proof_digest=NEW.final_proof_digest AND p.pause_digest=NEW.pause_digest AND p.final_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s
      JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_final_close_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.admission_token=p.admission_token AND g.final_seal_token=p.seal_token AND g.final_proof_digest=p.proof_digest AND g.pause_digest=p.pause_digest
        AND p.final_verified_at<=g.approved_at AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release B FINAL close grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.admission_token<>NEW.admission_token
 OR OLD.final_seal_token<>NEW.final_seal_token OR OLD.final_proof_digest<>NEW.final_proof_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B FINAL close grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_grants
BEGIN SELECT RAISE(ABORT,'release B FINAL close grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p WHERE p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.close_grant_digest=NEW.grant_digest
   AND p.mode='DISPATCH' AND NEW.ready_stamp<>p.pause_stamp AND NEW.ready_status=p.next_ready_status
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์','replacement',NEW.ready_status,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.pause_stamp,'replacement',NEW.ready_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B FINAL close attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_spend_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p JOIN serial_pilot_release_b_final_close_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.close_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH'
   AND a.ready_status=p.next_ready_status AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH')
BEGIN SELECT RAISE(ABORT,'release B FINAL close spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_guard
BEFORE INSERT ON serial_pilot_release_b_final_closes
WHEN NEW.closed_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.close_token=NEW.close_token OR r.close_digest=NEW.close_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p JOIN serial_pilot_release_b_final_close_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_final_close_grants original ON original.grant_digest=a.grant_digest AND original.mode='DISPATCH'
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.admission_token=p.admission_token AND original.final_seal_token=p.seal_token AND original.final_proof_digest=p.proof_digest AND original.pause_digest=p.pause_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode='OBSERVE'
   AND p.admission_token=NEW.admission_token AND p.lease_token=NEW.lease_token
   AND p.seal_token=NEW.final_seal_token AND p.proof_digest=NEW.final_proof_digest AND a.ready_status=p.next_ready_status
   AND p.close_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.closed_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE p.operation_token=NEW.operation_token AND p.final_proof_grant_digest IS NOT NULL
     AND p.close_grant_digest=NEW.observation_grant_digest AND p.mode='OBSERVE')
BEGIN SELECT RAISE(ABORT,'release B FINAL close result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_attempts
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_attempts
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_spends
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_spends
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_closes
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_closes
BEGIN SELECT RAISE(ABORT,'release B FINAL close evidence retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_intents AS
SELECT r.operation_token,r.round_id,r.closed_at,n.admitted_at,n.stage_index,n.lease_token,n.lease_until,
  b.spreadsheet_id,b.job_id,b.expense_id,b.source_version,b.trace_id,b.epoch_id
FROM serial_pilot_release_b_final_closes r
JOIN serial_pilot_release_b_final_admissions n ON n.operation_token=r.operation_token AND n.admission_token=r.admission_token
  AND n.round_id=r.round_id AND n.lease_token=r.lease_token AND n.stage_index=r.stage_index
JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_close_apply
AFTER INSERT ON serial_pilot_release_b_final_closes
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
    THEN RAISE(ABORT,'release B FINAL close schema unverified') END;
  UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.closed_at
    WHERE state='ADMITTED' AND verified_at IS NULL AND operation_token=NEW.operation_token
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
        AND i.epoch_id=stable_recovery_operations.epoch_id AND i.admitted_at=stable_recovery_operations.admitted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B FINAL close operation unapplied') END;
  UPDATE stable_recovery_epochs SET state='COMPLETE',updated_at=NEW.closed_at
    WHERE state='ARMED' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
      WHERE i.operation_token=NEW.operation_token AND i.epoch_id=stable_recovery_epochs.epoch_id
        AND i.spreadsheet_id=stable_recovery_epochs.spreadsheet_id AND i.expense_id=stable_recovery_epochs.target_key
        AND i.source_version=stable_recovery_epochs.target_version AND stable_recovery_epochs.target_type='EXPENSE')
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=stable_recovery_epochs.epoch_id AND o.state='ADMITTED');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B FINAL close epoch unapplied') END;
  UPDATE sync_jobs SET status='COMPLETED',updated_at=NEW.closed_at,lease_token=NULL,lease_until=NULL
    WHERE status='PROCESSING' AND last_error IS NULL AND next_attempt_at IS NULL
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
        AND i.job_id=sync_jobs.job_id AND i.expense_id=sync_jobs.entity_key AND i.source_version=sync_jobs.entity_version
        AND i.trace_id=sync_jobs.trace_id AND sync_jobs.entity_type='EXPENSE' AND sync_jobs.attempt_count=i.stage_index+2
        AND sync_jobs.lease_token=i.lease_token AND sync_jobs.lease_until=i.lease_until AND sync_jobs.updated_at=i.admitted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B FINAL close job unapplied') END;
  DELETE FROM stable_workbook_claims WHERE operation_token=NEW.operation_token AND state='HELD' AND phase='SERIAL_PILOT_ADOPTED'
    AND review_reason IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
      AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND i.admitted_at=stable_workbook_claims.updated_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B FINAL close claim unapplied') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_adoption_no_operation_update;
CREATE TRIGGER serial_pilot_release_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.claim_token IN (OLD.operation_token,NEW.operation_token) OR b.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=NEW.verified_at
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=OLD.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PENDING' AND j.attempt_count=1
       AND j.last_error='ISSUE348_RELEASE_B_RAW_READY' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=a.adopted_at
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.epoch_id=OLD.epoch_id AND b.claim_token=OLD.operation_token))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token AND c.state='HELD'
     AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=3
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until AND j.updated_at=i.detail_admitted_at
     WHERE i.next_stage='DETAIL' AND i.epoch_id=OLD.epoch_id AND i.raw_operation_token=OLD.operation_token
       AND i.raw_admitted_at=OLD.admitted_at AND i.detail_admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=i.admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.prior_operation_token=OLD.operation_token
       AND i.prior_admitted_at=OLD.admitted_at AND i.admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=i.admitted_at
       AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.admitted_at
       AND i.closed_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_epoch_update;
CREATE TRIGGER serial_pilot_release_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW')))
 AND NOT (OLD.rowid=NEW.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_key=OLD.target_key AND NEW.target_version=OLD.target_version
   AND NEW.created_at=OLD.created_at AND ((OLD.state='ARMED' AND NEW.state='REVIEW') OR (OLD.state='REVIEW' AND NEW.state='CLOSED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.epoch_id=OLD.epoch_id
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='REVIEW' AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED'
       AND j.updated_at=p.parked_at
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_type='EXPENSE' AND NEW.target_key=OLD.target_key
   AND NEW.target_version=OLD.target_version AND NEW.created_at=OLD.created_at
   AND OLD.state='ARMED' AND NEW.state='COMPLETE'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state='VERIFIED' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.spreadsheet_id=OLD.spreadsheet_id AND i.expense_id=OLD.target_key
       AND i.source_version=OLD.target_version AND i.closed_at=NEW.updated_at)
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=OLD.epoch_id AND o.state='ADMITTED'))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_job_update;
CREATE TRIGGER serial_pilot_release_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN sync_jobs s ON s.job_id=b.job_id
  WHERE s.rowid IN (OLD.rowid,NEW.rowid) OR b.job_id IN (OLD.job_id,NEW.job_id)
  OR (OLD.entity_type='EXPENSE' AND b.expense_id=OLD.entity_key AND b.source_version=OLD.entity_version)
  OR (NEW.entity_type='EXPENSE' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status='PROCESSING' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.job_id=OLD.job_id
     AND l.stage='DAILY' AND l.lease_token=NEW.lease_token AND l.lease_until=NEW.lease_until AND l.issued_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND OLD.last_error IS NULL AND NEW.status='REVIEW' AND NEW.attempt_count=0 AND NEW.lease_token IS NULL
   AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL AND NEW.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.job_id=OLD.job_id
     JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state='ARMED'
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND OLD.attempt_count=1 AND NEW.attempt_count=1
   AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.status='PENDING'
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.last_error='ISSUE348_RELEASE_B_RAW_READY'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_scope b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id
     WHERE b.job_id=OLD.job_id AND b.lease_token=OLD.lease_token AND b.lease_until=OLD.lease_until
       AND r.verified_at=NEW.updated_at AND r.next_stage='EXPENSE_RAW'))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=1 AND OLD.last_error='ISSUE348_RELEASE_B_RAW_READY'
   AND OLD.next_attempt_at IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status='PROCESSING' AND NEW.attempt_count=2 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=r.round_id AND a.admitted_at=NEW.updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.job_id=OLD.job_id
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.raw_operation_token AND c.state='HELD'
     AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     AND c.updated_at=i.raw_admitted_at WHERE i.job_id=OLD.job_id AND i.next_stage='DETAIL'
     AND i.raw_lease_token=OLD.lease_token AND i.raw_lease_until=OLD.lease_until AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_lease_token=NEW.lease_token AND i.detail_lease_until=NEW.lease_until AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND NEW.status=OLD.status AND NEW.attempt_count=OLD.attempt_count+1
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.prior_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=i.prior_admitted_at
     JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=i.spreadsheet_id
       AND pace.last_admission_ms=CAST(round(unixepoch(i.admitted_at,'subsec')*1000) AS INTEGER)
       AND pace.window_minute=CAST(unixepoch(i.admitted_at)/60 AS INTEGER) AND pace.reserved_units=52
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.entity_type='EXPENSE' AND OLD.attempt_count=i.stage_index+1 AND NEW.attempt_count=i.stage_index+2
       AND OLD.lease_token=i.prior_lease_token AND OLD.lease_until=i.prior_lease_until AND OLD.updated_at=i.prior_admitted_at
       AND NEW.lease_token=i.lease_token AND NEW.lease_until=i.lease_until AND NEW.updated_at=i.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_type='EXPENSE' AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND NEW.status='COMPLETED' AND OLD.attempt_count=NEW.attempt_count
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state='COMPLETE' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state='VERIFIED' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.attempt_count=i.stage_index+2 AND OLD.lease_token=i.lease_token AND OLD.lease_until=i.lease_until
       AND OLD.updated_at=i.admitted_at AND NEW.updated_at=i.closed_at))
BEGIN
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_final_admission_claim_delete;
CREATE TRIGGER serial_pilot_release_b_final_admission_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=OLD.operation_token)
 AND NOT (OLD.state='HELD' AND OLD.phase='SERIAL_PILOT_ADOPTED' AND OLD.review_reason IS NULL
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state='COMPLETE' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state='VERIFIED' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='COMPLETED' AND j.attempt_count=i.stage_index+2
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.updated_at=i.closed_at
     WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.updated_at))
BEGIN SELECT RAISE(ABORT,'release B FINAL claim fenced'); END;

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
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND NEW.attempt_count=OLD.attempt_count+1
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=i.prior_admitted_at
     JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=i.spreadsheet_id
       AND pace.last_admission_ms=CAST(round(unixepoch(i.admitted_at,''subsec'')*1000) AS INTEGER)
       AND pace.window_minute=CAST(unixepoch(i.admitted_at)/60 AS INTEGER) AND pace.reserved_units=52
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.entity_type=''EXPENSE'' AND OLD.attempt_count=i.stage_index+1 AND NEW.attempt_count=i.stage_index+2
       AND OLD.lease_token=i.prior_lease_token AND OLD.lease_until=i.prior_lease_until AND OLD.updated_at=i.prior_admitted_at
       AND NEW.lease_token=i.lease_token AND NEW.lease_until=i.lease_until AND NEW.updated_at=i.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_type=''EXPENSE'' AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.attempt_count=NEW.attempt_count
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state=''COMPLETE'' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state=''VERIFIED'' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.attempt_count=i.stage_index+2 AND OLD.lease_token=i.lease_token AND OLD.lease_until=i.lease_until
       AND OLD.updated_at=i.admitted_at AND NEW.updated_at=i.closed_at))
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
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=b.round_id AND n.operation_token=c.operation_token)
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
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2 AND j.lease_token=i.lease_token
     AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.prior_operation_token=OLD.operation_token AND i.prior_admitted_at=OLD.updated_at
       AND i.operation_token=NEW.operation_token AND i.admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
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
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.prior_operation_token=OLD.operation_token
       AND i.prior_admitted_at=OLD.admitted_at AND i.admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.admitted_at
       AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.admitted_at
       AND i.closed_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END'),
 ('trigger','serial_pilot_release_b_provider_fence','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=b.round_id AND n.operation_token=NEW.operation_token)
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
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.prior_operation_token AND prior.admitted_at=i.prior_admitted_at
     AND prior.state=''VERIFIED'' AND prior.verified_at=i.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2 AND j.updated_at=i.admitted_at
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until
     WHERE i.epoch_id=NEW.epoch_id AND i.operation_token=NEW.operation_token AND i.admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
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

DROP VIEW IF EXISTS serial_pilot_release_b_final_admission_catalogue;
CREATE VIEW serial_pilot_release_b_final_admission_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_final_admission_raw_predecessors','serial_pilot_release_b_final_admission_raw_predecessors',
  'CREATE VIEW serial_pilot_release_b_final_admission_raw_predecessors AS
WITH empty AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_admission_intents WHERE item_count=0 AND next_stage=''FINAL''),
  raw AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_raw_ready_lineage)
SELECT
  p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,
  p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,
  p.origin_notice_identity,p.epoch_id,empty.plan_json AS plan_json,empty.plan_digest AS plan_digest,
  empty.detail_ready_digest AS plan_ready_digest,0 AS item_count,0 AS stage_index,NULL AS item_id,
  empty.raw_operation_token AS operation_token,empty.raw_lease_token AS lease_token,empty.raw_lease_until AS lease_until,
  empty.pacing_limit AS pacing_limit,empty.raw_admitted_at AS admitted_at,
  p.ledger_before_rows+(p.ledger_write_mode=''APPEND'') AS raw_rows,p.pause_digest,p.pause_stamp,p.ledger_prepare_token,
  p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_target_row,p.ledger_before_rows,p.ledger_write_mode,
  p.ledger_marker,p.ledger_reservation_marker,p.ledger_before_digest,p.ledger_payload_digest,p.grid_digest,
  p.request_body,empty.detail_ready_status AS recorded_ready_status,empty.detail_ready_stamp AS recorded_ready_stamp,
  NULL AS attempt_token,NULL AS dispatch_token,NULL AS ready_request_digest,NULL AS observation_grant_digest,
  NULL AS observer_fence,''EXPENSE_RAW'' AS source_stage,p.raw_proof_digest AS proof_digest,
  p.raw_preimage_digest AS preimage_digest,p.raw_proof_grant_digest AS proof_grant_digest,
  p.raw_proof_fence AS proof_fence,empty.detail_ready_digest AS ready_digest,empty.detail_admitted_at AS cursor_at
FROM empty
JOIN raw p ON p.round_id=empty.round_id AND p.raw_operation_token=empty.raw_operation_token AND p.raw_lease_token=empty.raw_lease_token
  AND p.raw_lease_until=empty.raw_lease_until AND p.raw_admitted_at=empty.raw_admitted_at AND p.raw_proof_digest=empty.raw_proof_digest
  AND p.raw_proof_verified_at=empty.raw_proof_verified_at AND p.source_digest=empty.source_digest AND p.source_revision=empty.source_revision
JOIN serial_pilot_release_b_empty_detail_final_cursors e ON e.round_id=empty.round_id AND e.job_id=empty.job_id
  AND e.raw_operation_token=empty.raw_operation_token AND e.raw_lease_token=empty.raw_lease_token AND e.detail_ready_digest=empty.detail_ready_digest
  AND e.plan_digest=empty.plan_digest AND e.source_digest=empty.source_digest AND e.source_revision=empty.source_revision
  AND e.detail_admitted_at=empty.detail_admitted_at AND e.next_stage=''FINAL''
WHERE empty.plan_json=''[]''
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.round_id=empty.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=empty.round_id)'),
 ('view','serial_pilot_release_b_final_admission_detail_predecessors','serial_pilot_release_b_final_admission_detail_predecessors',
  'CREATE VIEW serial_pilot_release_b_final_admission_detail_predecessors AS
WITH ready AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_cursors)
SELECT
  p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,
  p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,
  p.origin_notice_identity,p.epoch_id,p.plan_json,p.plan_digest,p.plan_ready_digest,p.item_count,p.stage_index,p.item_id,
  p.operation_token,p.lease_token,p.lease_until,p.pacing_limit,p.admitted_at,p.raw_rows,p.pause_digest,p.pause_stamp,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_target_row,p.ledger_before_rows,
  p.ledger_write_mode,p.ledger_marker,p.ledger_reservation_marker,p.ledger_before_digest,p.ledger_payload_digest,
  p.grid_digest,p.request_body,p.recorded_ready_status,p.recorded_ready_stamp,p.attempt_token,p.dispatch_token,
  p.ready_request_digest,p.observation_grant_digest,p.observer_fence,''DETAIL'' AS source_stage,
  p.detail_proof_digest AS proof_digest,p.detail_preimage_digest AS preimage_digest,
  p.detail_proof_grant_digest AS proof_grant_digest,p.detail_proof_fence AS proof_fence,
  p.observation_digest AS ready_digest,p.verified_at AS cursor_at
FROM ready p
WHERE p.next_stage=''FINAL'' AND p.next_stage_index IS NULL AND p.next_item_id IS NULL
  AND p.stage_index=p.item_count AND p.item_count BETWEEN 1 AND 500
  AND (SELECT count(*) FROM ready prior WHERE prior.round_id=p.round_id)=p.item_count
  AND NOT EXISTS(SELECT 1 FROM json_each(p.plan_json) item WHERE NOT EXISTS(SELECT 1 FROM ready prior
    WHERE prior.round_id=p.round_id AND prior.spreadsheet_id=p.spreadsheet_id AND prior.epoch_id=p.epoch_id
      AND prior.plan_digest=p.plan_digest AND prior.plan_json=p.plan_json AND prior.plan_ready_digest=p.plan_ready_digest
      AND prior.source_revision=p.source_revision AND prior.source_digest=p.source_digest AND prior.source_version=p.source_version
      AND prior.stage_index=CAST(item.key AS INTEGER)+1 AND prior.item_id=item.value
      AND ((prior.stage_index<p.stage_index AND prior.next_stage=''DETAIL'') OR prior.operation_token=p.operation_token)))'),
 ('view','serial_pilot_release_b_final_admission_predecessors','serial_pilot_release_b_final_admission_predecessors',
  'CREATE VIEW serial_pilot_release_b_final_admission_predecessors AS
SELECT * FROM serial_pilot_release_b_final_admission_raw_predecessors
UNION ALL
SELECT * FROM serial_pilot_release_b_final_admission_detail_predecessors'),
 ('view','serial_pilot_release_b_final_admission_plans','serial_pilot_release_b_final_admission_plans',
  'CREATE VIEW serial_pilot_release_b_final_admission_plans AS
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.job_id,b.expense_id,b.trace_id,b.source_version,b.source_revision,
  raw.source_digest,b.posting_month,b.owner_grant_digest,b.notice_sheet_id,g.notice_sheet_name,b.daily_sheet_id,g.daily_sheet_name,
  b.raw_sheet_id,g.raw_sheet_name,b.detail_sheet_id,g.detail_sheet_name,b.notice_style_digest,b.origin_notice_identity,b.epoch_id,
  a.plan_json,a.plan_digest,a.item_count,a.next_stage AS admission_next_stage,a.ready_digest AS plan_ready_digest,
  a.admitted_at AS plan_admitted_at,n.operation_token AS raw_operation_token,n.lease_token AS raw_lease_token,
  n.lease_until AS raw_lease_until,n.pacing_limit AS raw_pacing_limit,n.admitted_at AS raw_admitted_at,
  rp.proof_digest AS raw_proof_digest,ra.ready_status AS raw_ready_status,ra.ready_stamp AS raw_ready_stamp
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.round_id=b.round_id
  AND g.spreadsheet_id=b.spreadsheet_id AND g.source_revision=b.source_revision
JOIN serial_pilot_release_b_detail_admissions a ON a.round_id=b.round_id
JOIN serial_pilot_release_b_detail_admission_grants ag ON ag.grant_digest=a.grant_digest AND ag.round_id=a.round_id
  AND ag.owner_grant_digest=b.owner_grant_digest AND ag.ready_digest=a.ready_digest
  AND ag.approved_at<=a.admitted_at AND a.admitted_at<ag.expires_at AND (ag.revoked_at IS NULL OR a.admitted_at<=ag.revoked_at)
JOIN serial_pilot_release_b_raw_admissions n ON n.round_id=b.round_id AND n.stage_index=0
JOIN serial_pilot_release_b_raw_proofs rp ON rp.round_id=b.round_id
JOIN serial_pilot_release_b_raw_ledger_preparations dp ON dp.round_id=b.round_id AND dp.prepare_token=rp.prepare_token
  AND dp.request_digest=rp.request_digest
JOIN serial_pilot_release_b_raw_ledger_spends ds ON ds.round_id=b.round_id AND ds.prepare_token=rp.prepare_token
  AND ds.dispatch_token=rp.dispatch_token AND ds.request_digest=rp.request_digest AND ds.started_at<=rp.verified_at
JOIN stable_projection_writes raw ON raw.spreadsheet_id=b.spreadsheet_id AND raw.entity_type=''EXPENSE'' AND raw.entity_id=b.expense_id
  AND raw.projection=''EXPENSE_RAW'' AND raw.source_version=b.source_version AND raw.sheet_id=b.raw_sheet_id AND raw.sheet_name=g.raw_sheet_name
  AND raw.operation_token=n.operation_token AND raw.state=''VERIFIED'' AND raw.updated_at=rp.verified_at
JOIN serial_pilot_release_b_raw_ready_results r ON r.round_id=b.round_id AND r.observation_digest=a.ready_digest
  AND r.next_stage=''DETAIL'' AND rp.verified_at<=r.verified_at AND r.verified_at<=ag.approved_at
JOIN serial_pilot_release_b_raw_ready_attempts ra ON ra.round_id=b.round_id AND ra.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_raw_ready_spends rs ON rs.round_id=b.round_id AND rs.attempt_token=r.attempt_token
  AND rs.dispatch_token=r.dispatch_token AND rs.request_digest=ra.request_digest AND ra.prepared_at<=rs.started_at AND rs.started_at<=r.verified_at'),
 ('view','serial_pilot_release_b_final_admission_detail_steps','serial_pilot_release_b_final_admission_detail_steps',
  'CREATE VIEW serial_pilot_release_b_final_admission_detail_steps AS
SELECT a.round_id,a.stage_index,a.first_item_id AS item_id,a.operation_token,a.lease_token,a.lease_until,a.pacing_limit,a.admitted_at,
  NULL AS prior_operation_token,a.ready_digest AS prior_ready_digest,NULL AS prior_proof_digest,a.plan_digest
FROM serial_pilot_release_b_detail_admissions a WHERE a.next_stage=''DETAIL''
UNION ALL
SELECT n.round_id,n.stage_index,n.item_id,n.operation_token,n.lease_token,n.lease_until,n.pacing_limit,n.admitted_at,
  n.prior_operation_token,n.prior_ready_digest,n.prior_proof_digest,n.plan_digest
FROM serial_pilot_release_b_detail_continuations n'),
 ('view','serial_pilot_release_b_final_admission_detail_witnesses','serial_pilot_release_b_final_admission_detail_witnesses',
  'CREATE VIEW serial_pilot_release_b_final_admission_detail_witnesses AS
WITH plans AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_plans)
SELECT b.*,d.stage_index,d.item_id,d.operation_token,d.lease_token,d.lease_until,d.pacing_limit,d.admitted_at,
  d.prior_operation_token,d.prior_ready_digest,d.prior_proof_digest,
  rp.proof_digest,r.observation_digest AS ready_digest,r.verified_at AS cursor_at,ra.ready_status AS recorded_ready_status,
  ra.ready_stamp AS recorded_ready_stamp,r.next_stage,r.next_stage_index,r.next_item_id
FROM plans b
JOIN serial_pilot_release_b_final_admission_detail_steps d ON d.round_id=b.round_id AND d.plan_digest=b.plan_digest
  AND d.stage_index BETWEEN 1 AND b.item_count AND d.item_id=json_extract(b.plan_json,''$[''||(d.stage_index-1)||'']'')
JOIN serial_pilot_release_b_detail_pause_results pa ON pa.operation_token=d.operation_token AND pa.round_id=d.round_id
  AND pa.stage_index=d.stage_index AND pa.item_id=d.item_id AND pa.lease_token=d.lease_token AND pa.plan_digest=d.plan_digest
JOIN serial_pilot_release_b_detail_ledger_preparations dp ON dp.operation_token=d.operation_token AND dp.round_id=d.round_id
  AND dp.stage_index=d.stage_index AND pa.verified_at<=dp.prepared_at
JOIN serial_pilot_release_b_detail_ledger_spends ds ON ds.operation_token=d.operation_token AND ds.prepare_token=dp.prepare_token
  AND ds.request_digest=dp.request_digest AND dp.prepared_at<=ds.started_at
JOIN serial_pilot_release_b_detail_proofs rp ON rp.operation_token=d.operation_token AND rp.round_id=d.round_id
  AND rp.stage_index=d.stage_index AND rp.item_id=d.item_id AND rp.prepare_token=ds.prepare_token
  AND rp.dispatch_token=ds.dispatch_token AND rp.request_digest=ds.request_digest AND ds.started_at<=rp.verified_at
JOIN stable_projection_writes w ON w.spreadsheet_id=b.spreadsheet_id AND w.entity_type=''EXPENSE'' AND w.entity_id=b.expense_id||''|''||d.item_id
  AND w.projection=''DETAIL'' AND w.sheet_id=b.detail_sheet_id AND w.sheet_name=b.detail_sheet_name
  AND w.source_version=b.source_version AND w.source_digest=b.source_digest AND w.operation_token=d.operation_token
  AND w.state=''VERIFIED'' AND w.updated_at=rp.verified_at
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id AND e.projection=w.projection
  AND e.operation_kind=''CONFIRM'' AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name AND e.source_version=w.source_version
  AND e.operation_token=w.operation_token AND e.marker=dp.marker AND e.target_row=dp.target_row AND e.before_rows=dp.before_rows
  AND e.write_mode=dp.write_mode AND e.before_digest=dp.before_digest AND e.payload_digest=dp.payload_digest AND e.created_at=dp.prepared_at
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=w.spreadsheet_id AND m.sheet_id=w.sheet_id AND m.entity_id=w.entity_id
  AND m.source_version=w.source_version AND m.operation_token=w.operation_token AND m.marker=dp.reservation_marker AND m.created_at=dp.prepared_at
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type AND i.entity_id=w.entity_id
  AND i.projection=w.projection AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name AND i.source_version=w.source_version
  AND i.source_digest=w.source_digest AND i.preimage_width=26 AND i.preimage_digest=rp.preimage_digest AND i.created_at=rp.verified_at
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=d.operation_token AND r.round_id=d.round_id
  AND r.stage_index=d.stage_index AND r.item_id=d.item_id AND rp.verified_at<=r.verified_at
JOIN serial_pilot_release_b_detail_ready_attempts ra ON ra.operation_token=d.operation_token AND ra.round_id=d.round_id
  AND ra.stage_index=d.stage_index AND ra.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_detail_ready_spends rs ON rs.operation_token=d.operation_token AND rs.attempt_token=r.attempt_token
  AND rs.dispatch_token=r.dispatch_token AND rs.request_digest=ra.request_digest AND ra.prepared_at<=rs.started_at AND rs.started_at<=r.verified_at
WHERE (d.stage_index=b.item_count AND r.next_stage=''FINAL'' AND r.next_stage_index IS NULL AND r.next_item_id IS NULL)
   OR (d.stage_index<b.item_count AND r.next_stage=''DETAIL'' AND r.next_stage_index=d.stage_index+1
     AND r.next_item_id=json_extract(b.plan_json,''$[''||d.stage_index||'']''))'),
 ('view','serial_pilot_release_b_final_admission_predecessor_keys','serial_pilot_release_b_final_admission_predecessor_keys',
  'CREATE VIEW serial_pilot_release_b_final_admission_predecessor_keys AS
WITH detail AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_detail_witnesses)
SELECT
  p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,
  p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,
  p.origin_notice_identity,p.epoch_id,p.plan_json,p.plan_digest,p.plan_ready_digest,p.item_count,
  0 AS stage_index,p.raw_operation_token AS operation_token,p.raw_lease_token AS lease_token,p.raw_lease_until AS lease_until,
  p.raw_pacing_limit AS pacing_limit,p.raw_admitted_at AS admitted_at,''EXPENSE_RAW'' AS source_stage,p.raw_proof_digest AS proof_digest,
  p.plan_ready_digest AS ready_digest,p.plan_admitted_at AS cursor_at,p.raw_ready_status AS recorded_ready_status,p.raw_ready_stamp AS recorded_ready_stamp
FROM serial_pilot_release_b_final_admission_plans p
WHERE p.admission_next_stage=''FINAL'' AND p.item_count=0 AND p.plan_json=''[]''
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=p.round_id)
UNION ALL
SELECT
  p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,
  p.source_digest,p.posting_month,p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,
  p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,
  p.origin_notice_identity,p.epoch_id,p.plan_json,p.plan_digest,p.plan_ready_digest,p.item_count,
  p.stage_index,p.operation_token,p.lease_token,p.lease_until,p.pacing_limit,p.admitted_at,''DETAIL'',p.proof_digest,
  p.ready_digest,p.cursor_at,p.recorded_ready_status,p.recorded_ready_stamp
FROM detail p
WHERE p.next_stage=''FINAL'' AND p.stage_index=p.item_count AND p.item_count BETWEEN 1 AND 500
  AND (SELECT count(*) FROM detail d WHERE d.round_id=p.round_id)=p.item_count
  AND NOT EXISTS(SELECT 1 FROM json_each(p.plan_json) item WHERE NOT EXISTS(SELECT 1 FROM detail d
    WHERE d.round_id=p.round_id AND d.stage_index=CAST(item.key AS INTEGER)+1 AND d.item_id=item.value
      AND ((d.stage_index=1 AND d.prior_ready_digest=p.plan_ready_digest)
        OR EXISTS(SELECT 1 FROM detail earlier JOIN stable_recovery_operations prior
          ON prior.operation_token=earlier.operation_token AND prior.epoch_id=p.epoch_id AND prior.state=''VERIFIED''
          AND prior.admitted_at=earlier.admitted_at AND prior.verified_at=d.admitted_at
          WHERE earlier.round_id=p.round_id AND earlier.stage_index=d.stage_index-1 AND earlier.operation_token=d.prior_operation_token
            AND earlier.ready_digest=d.prior_ready_digest AND earlier.proof_digest=d.prior_proof_digest))))'),
 ('view','serial_pilot_release_b_final_admission_scope','serial_pilot_release_b_final_admission_scope',
  'CREATE VIEW serial_pilot_release_b_final_admission_scope AS
WITH ready AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_predecessor_keys)
SELECT p.*
FROM ready p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.fingerprint=p.incident_fingerprint
  AND scope.spreadsheet_id=p.spreadsheet_id AND scope.source_revision=p.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=p.source_revision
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
  AND p.stage_index=p.item_count
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status=''PROCESSING'' AND j.job_id<>p.job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND (SELECT count(*) FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE''
    AND w.projection=''DETAIL'' AND substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|'')=p.item_count
  AND (SELECT count(*) FROM continuous_ledger_write_evidence w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.projection=''DETAIL''
    AND substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|'')=p.item_count
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence e WHERE e.spreadsheet_id=p.spreadsheet_id AND e.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches d WHERE d.spreadsheet_id=p.spreadsheet_id AND d.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_final_admission_authority','serial_pilot_release_b_final_admission_authority',
  'CREATE VIEW serial_pilot_release_b_final_admission_authority AS
SELECT p.*,g.grant_digest AS final_admission_grant_digest,g.worker_version AS final_admission_worker,
  g.reader_digest AS final_admission_reader,g.external_fence_digest AS final_admission_fence
FROM serial_pilot_release_b_final_admission_scope p
JOIN serial_pilot_release_b_final_admission_grants g ON g.prior_operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.source_stage=p.source_stage AND g.item_count=p.item_count
  AND g.ready_digest=p.ready_digest AND g.plan_digest=p.plan_digest AND p.cursor_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_grants other
    WHERE other.round_id=g.round_id AND other.grant_digest<>g.grant_digest
    AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_final_admission_lineage','serial_pilot_release_b_final_admission_lineage',
  'CREATE VIEW serial_pilot_release_b_final_admission_lineage AS
WITH predecessor AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_final_admission_predecessor_keys)
SELECT p.*,n.operation_token AS final_operation_token,n.lease_token AS final_lease_token,n.admitted_at AS final_admitted_at,
  n.lease_until AS final_lease_until,n.stage_index AS final_stage_index,n.pacing_limit AS final_pacing_limit,
  n.admission_token AS final_admission_token,n.grant_digest AS final_admission_grant_digest,
  g.worker_version AS final_admission_worker,g.reader_digest AS final_admission_reader,g.external_fence_digest AS final_admission_fence
FROM predecessor p
JOIN serial_pilot_release_b_final_admissions n ON n.prior_operation_token=p.operation_token AND n.round_id=p.round_id
  AND n.prior_ready_digest=p.ready_digest AND n.prior_proof_digest=p.proof_digest AND n.plan_digest=p.plan_digest
  AND n.source_stage=p.source_stage AND n.item_count=p.item_count AND n.prior_lease_token=p.lease_token
  AND n.prior_admitted_at=p.admitted_at AND n.prior_lease_until=p.lease_until AND n.prior_pacing_limit=p.pacing_limit
JOIN serial_pilot_release_b_final_admission_grants g ON g.grant_digest=n.grant_digest AND g.round_id=n.round_id
  AND g.prior_operation_token=n.prior_operation_token AND g.owner_grant_digest=p.owner_grant_digest
  AND g.ready_digest=n.prior_ready_digest AND g.plan_digest=n.plan_digest AND g.source_stage=n.source_stage AND g.item_count=n.item_count
  AND p.cursor_at<=g.approved_at AND g.approved_at<=n.admitted_at AND n.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR n.admitted_at<=g.revoked_at)
JOIN stable_recovery_operations prior ON prior.operation_token=n.prior_operation_token AND prior.epoch_id=p.epoch_id
  AND prior.state=''VERIFIED'' AND prior.admitted_at=n.prior_admitted_at AND prior.verified_at=n.admitted_at
JOIN stable_recovery_operations current ON current.operation_token=n.operation_token AND current.epoch_id=p.epoch_id
  AND current.admitted_at=n.admitted_at
  AND ((current.state=''ADMITTED'' AND current.verified_at IS NULL) OR (current.state=''VERIFIED'' AND n.admitted_at<=current.verified_at))'),
 ('trigger','serial_pilot_release_b_final_admission_grant_guard','serial_pilot_release_b_final_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.operation_token=NEW.prior_operation_token AND p.owner_grant_digest=NEW.owner_grant_digest AND p.source_stage=NEW.source_stage
   AND p.ready_digest=NEW.ready_digest AND p.plan_digest=NEW.plan_digest AND p.item_count=NEW.item_count AND p.cursor_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission grant unverified''); END'),
 ('trigger','serial_pilot_release_b_final_admission_grant_update','serial_pilot_release_b_final_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.prior_operation_token<>NEW.prior_operation_token
 OR OLD.source_stage<>NEW.source_stage OR OLD.ready_digest<>NEW.ready_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.item_count<>NEW.item_count
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B FINAL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_admission_grant_no_delete','serial_pilot_release_b_final_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_admission_grants
BEGIN SELECT RAISE(ABORT,''release B FINAL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_admission_guard','serial_pilot_release_b_final_admissions',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_guard
BEFORE INSERT ON serial_pilot_release_b_final_admissions
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.rowid=NEW.rowid OR n.round_id=NEW.round_id
   OR n.grant_digest=NEW.grant_digest OR n.prior_operation_token=NEW.prior_operation_token
   OR n.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR i.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR i.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
   WHERE a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.operation_token=NEW.prior_operation_token AND p.final_admission_grant_digest=NEW.grant_digest
   AND p.ready_digest=NEW.prior_ready_digest AND p.proof_digest=NEW.prior_proof_digest AND p.plan_digest=NEW.plan_digest
   AND p.source_stage=NEW.source_stage AND p.item_count=NEW.item_count
   AND p.lease_token=NEW.prior_lease_token AND p.lease_until=NEW.prior_lease_until
   AND p.admitted_at=NEW.prior_admitted_at AND p.pacing_limit=NEW.prior_pacing_limit
   AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)>=75000)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission unverified''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_update','serial_pilot_release_b_final_admissions',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_admissions
BEGIN SELECT RAISE(ABORT,''release B FINAL admission immutable''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_delete','serial_pilot_release_b_final_admissions',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_admissions
BEGIN SELECT RAISE(ABORT,''release B FINAL admission retained''); END'),
 ('trigger','serial_pilot_release_b_final_admission_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=OLD.operation_token)
 AND NOT (OLD.state=''HELD'' AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND OLD.review_reason IS NULL
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state=''COMPLETE'' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state=''VERIFIED'' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''COMPLETED'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.updated_at=i.closed_at
     WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.updated_at))
BEGIN SELECT RAISE(ABORT,''release B FINAL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=n.operation_token))
BEGIN SELECT RAISE(ABORT,''release B FINAL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_apply','serial_pilot_release_b_final_admissions',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_apply
AFTER INSERT ON serial_pilot_release_b_final_admissions
BEGIN
 UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
   reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
   last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.spreadsheet_id=stable_sheet_pacing.spreadsheet_id)
   AND last_admission_ms=CAST(round(unixepoch(NEW.prior_admitted_at,''subsec'')*1000) AS INTEGER)
   AND window_minute=CAST(unixepoch(NEW.prior_admitted_at)/60 AS INTEGER) AND reserved_units BETWEEN 52 AND NEW.prior_pacing_limit
   AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-last_admission_ms>=75000
   AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL admission pacing unapplied'') END;
 UPDATE sync_jobs SET attempt_count=NEW.stage_index+2,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.job_id=sync_jobs.job_id AND i.expense_id=sync_jobs.entity_key
     AND i.source_version=sync_jobs.entity_version AND i.trace_id=sync_jobs.trace_id)
   AND entity_type=''EXPENSE'' AND status=''PROCESSING'' AND attempt_count=NEW.stage_index+1
   AND last_error IS NULL AND next_attempt_at IS NULL AND lease_token=NEW.prior_lease_token
   AND lease_until=NEW.prior_lease_until AND updated_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL admission job unapplied'') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id)
   AND operation_token=NEW.prior_operation_token AND updated_at=NEW.prior_admitted_at AND state=''HELD''
   AND phase=''SERIAL_PILOT_ADOPTED'' AND review_reason IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL admission claim unapplied'') END;
 UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.epoch_id=stable_recovery_operations.epoch_id)
   AND operation_token=NEW.prior_operation_token AND state=''ADMITTED'' AND verified_at IS NULL AND admitted_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL admission predecessor unapplied'') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT operation_token,epoch_id,''ADMITTED'',admitted_at FROM serial_pilot_release_b_detail_continuation_intents
   WHERE operation_token=NEW.operation_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL admission operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_final_admission_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_notice_handoff','continuous_normal_notice_handoffs',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_notice_handoff
BEFORE INSERT ON continuous_normal_notice_handoffs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_final_notice','continuous_final_notice_evidence',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_final_notice
BEFORE INSERT ON continuous_final_notice_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_final_admission_no_notice_dispatch','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_no_notice_dispatch
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B FINAL admission provider evidence fenced''); END'))
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_b_final_close_grants','serial_pilot_release_b_final_close_grants',
  'CREATE TABLE serial_pilot_release_b_final_close_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  final_seal_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_proofs(seal_token),
  final_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_final_proofs(proof_digest),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_b_final_close_attempts','serial_pilot_release_b_final_close_attempts',
  'CREATE TABLE serial_pilot_release_b_final_close_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_admissions(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 ('table','serial_pilot_release_b_final_close_spends','serial_pilot_release_b_final_close_spends',
  'CREATE TABLE serial_pilot_release_b_final_close_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_close_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_b_final_closes','serial_pilot_release_b_final_closes',
  'CREATE TABLE serial_pilot_release_b_final_closes (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_close_spends(operation_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 501),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  admission_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  final_seal_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proofs(seal_token),
  final_proof_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proofs(proof_digest),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_close_grants(grant_digest),
  close_token TEXT NOT NULL UNIQUE CHECK(length(close_token)=36 AND close_token NOT IN (operation_token,admission_token,final_seal_token)),
  close_digest TEXT NOT NULL UNIQUE CHECK(length(close_digest)=64 AND close_digest NOT GLOB ''*[^a-f0-9]*''),
  closed_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',closed_at) IS closed_at)
) STRICT'),
 ('view','serial_pilot_release_b_final_close_scope','serial_pilot_release_b_final_close_scope',
  'CREATE VIEW serial_pilot_release_b_final_close_scope AS
SELECT p.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
  THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_b_final_proof_lineage p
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
  AND (SELECT count(*) FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))=p.item_count+2
  AND (SELECT count(*) FROM continuous_ledger_write_evidence e WHERE e.spreadsheet_id=p.spreadsheet_id
    AND (e.entity_id=p.expense_id OR substr(e.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))=p.item_count+1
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
 ('view','serial_pilot_release_b_final_close_authority','serial_pilot_release_b_final_close_authority',
  'CREATE VIEW serial_pilot_release_b_final_close_authority AS
SELECT p.*,g.grant_digest AS close_grant_digest,g.worker_version AS close_worker,g.reader_digest AS close_reader,
  g.external_fence_digest AS close_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_final_close_scope p
JOIN serial_pilot_release_b_final_close_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.stage_index=p.stage_index AND g.admission_token=p.admission_token
  AND g.final_seal_token=p.seal_token AND g.final_proof_digest=p.proof_digest AND g.pause_digest=p.pause_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
WHERE p.final_verified_at<=g.approved_at AND g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_final_close_lineage','serial_pilot_release_b_final_close_lineage',
  'CREATE VIEW serial_pilot_release_b_final_close_lineage AS
SELECT p.*,r.close_token,r.close_digest,r.closed_at,a.ready_status AS recorded_ready_status,a.ready_stamp AS recorded_ready_stamp,
  a.attempt_token AS ready_attempt_token,s.dispatch_token AS ready_dispatch_token,a.request_digest AS ready_request_digest,
  a.request_body AS ready_request_body,original.grant_digest AS close_dispatch_grant_digest,
  original.external_fence_digest AS close_dispatch_fence,observer.grant_digest AS close_observer_grant_digest,
  observer.worker_version AS close_observer_worker,observer.external_fence_digest AS close_observer_fence
FROM serial_pilot_release_b_final_proof_lineage p
JOIN serial_pilot_release_b_final_closes r ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
  AND r.admission_token=p.admission_token AND r.lease_token=p.lease_token
  AND r.final_seal_token=p.seal_token AND r.final_proof_digest=p.proof_digest
JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_final_close_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_final_close_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
  AND original.round_id=p.round_id AND original.owner_grant_digest=p.owner_grant_digest AND original.stage_index=p.stage_index
  AND original.operation_token=p.operation_token AND original.lease_token=p.lease_token AND original.admission_token=p.admission_token
  AND original.plan_digest=p.plan_digest AND original.final_seal_token=p.seal_token AND original.final_proof_digest=p.proof_digest AND original.pause_digest=p.pause_digest
  AND p.final_verified_at<=original.approved_at AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND original.expires_at<=p.lease_until AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_final_close_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode=''OBSERVE''
  AND observer.round_id=p.round_id AND observer.owner_grant_digest=p.owner_grant_digest AND observer.stage_index=p.stage_index
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.admission_token=p.admission_token
  AND observer.plan_digest=p.plan_digest AND observer.final_seal_token=p.seal_token AND observer.final_proof_digest=p.proof_digest AND observer.pause_digest=p.pause_digest
  AND observer.observer_attempt_token=a.attempt_token AND s.started_at<=observer.approved_at AND observer.approved_at<=r.closed_at
  AND r.closed_at<observer.expires_at AND (observer.revoked_at IS NULL OR r.closed_at<=observer.revoked_at)
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state=''VERIFIED'' AND o.admitted_at=p.admitted_at AND o.verified_at=r.closed_at
JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=p.expense_id AND e.target_version=p.source_version AND e.state=''COMPLETE'' AND e.updated_at=r.closed_at
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status=''COMPLETED'' AND j.attempt_count=p.stage_index+2 AND j.updated_at=r.closed_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
WHERE NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=p.operation_token)'),
 ('trigger','serial_pilot_release_b_final_close_grant_guard','serial_pilot_release_b_final_close_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_close_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.admission_token=NEW.admission_token
   AND p.seal_token=NEW.final_seal_token AND p.proof_digest=NEW.final_proof_digest AND p.pause_digest=NEW.pause_digest AND p.final_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s
      JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
        AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
      JOIN serial_pilot_release_b_final_close_grants g ON g.grant_digest=a.grant_digest AND g.mode=''DISPATCH''
        AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index
        AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest
        AND g.admission_token=p.admission_token AND g.final_seal_token=p.seal_token AND g.final_proof_digest=p.proof_digest AND g.pause_digest=p.pause_digest
        AND p.final_verified_at<=g.approved_at AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release B FINAL close grant unverified''); END'),
 ('trigger','serial_pilot_release_b_final_close_grant_update','serial_pilot_release_b_final_close_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_close_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.stage_index<>NEW.stage_index OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.plan_digest<>NEW.plan_digest OR OLD.admission_token<>NEW.admission_token
 OR OLD.final_seal_token<>NEW.final_seal_token OR OLD.final_proof_digest<>NEW.final_proof_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B FINAL close grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_grant_no_delete','serial_pilot_release_b_final_close_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_close_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_grants
BEGIN SELECT RAISE(ABORT,''release B FINAL close grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_attempt_guard','serial_pilot_release_b_final_close_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_close_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p WHERE p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.close_grant_digest=NEW.grant_digest
   AND p.mode=''DISPATCH'' AND NEW.ready_stamp<>p.pause_stamp AND NEW.ready_status=p.next_ready_status
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B FINAL close attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_final_close_spend_guard','serial_pilot_release_b_final_close_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_close_spend_guard
BEFORE INSERT ON serial_pilot_release_b_final_close_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p JOIN serial_pilot_release_b_final_close_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.close_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH''
   AND a.ready_status=p.next_ready_status AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'')
BEGIN SELECT RAISE(ABORT,''release B FINAL close spend unverified''); END'),
 ('trigger','serial_pilot_release_b_final_close_guard','serial_pilot_release_b_final_closes',
  'CREATE TRIGGER serial_pilot_release_b_final_close_guard
BEFORE INSERT ON serial_pilot_release_b_final_closes
WHEN NEW.closed_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index) OR r.attempt_token=NEW.attempt_token
   OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.close_token=NEW.close_token OR r.close_digest=NEW.close_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p JOIN serial_pilot_release_b_final_close_spends s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_final_close_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_final_close_grants original ON original.grant_digest=a.grant_digest AND original.mode=''DISPATCH''
     AND original.round_id=p.round_id AND original.stage_index=p.stage_index AND original.operation_token=p.operation_token
     AND original.lease_token=p.lease_token AND original.plan_digest=p.plan_digest AND original.owner_grant_digest=p.owner_grant_digest
     AND original.admission_token=p.admission_token AND original.final_seal_token=p.seal_token AND original.final_proof_digest=p.proof_digest AND original.pause_digest=p.pause_digest
     AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
     AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.operation_token=NEW.operation_token AND p.mode=''OBSERVE''
   AND p.admission_token=NEW.admission_token AND p.lease_token=NEW.lease_token
   AND p.seal_token=NEW.final_seal_token AND p.proof_digest=NEW.final_proof_digest AND a.ready_status=p.next_ready_status
   AND p.close_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
   AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.closed_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE p.operation_token=NEW.operation_token AND p.final_proof_grant_digest IS NOT NULL
     AND p.close_grant_digest=NEW.observation_grant_digest AND p.mode=''OBSERVE'')
BEGIN SELECT RAISE(ABORT,''release B FINAL close result unverified''); END'),
 ('trigger','serial_pilot_release_b_final_close_attempt_no_update','serial_pilot_release_b_final_close_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_close_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_attempts
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_attempt_no_delete','serial_pilot_release_b_final_close_attempts',
  'CREATE TRIGGER serial_pilot_release_b_final_close_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_attempts
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_spend_no_update','serial_pilot_release_b_final_close_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_close_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_close_spends
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_spend_no_delete','serial_pilot_release_b_final_close_spends',
  'CREATE TRIGGER serial_pilot_release_b_final_close_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_close_spends
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_result_no_update','serial_pilot_release_b_final_closes',
  'CREATE TRIGGER serial_pilot_release_b_final_close_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_closes
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('trigger','serial_pilot_release_b_final_close_result_no_delete','serial_pilot_release_b_final_closes',
  'CREATE TRIGGER serial_pilot_release_b_final_close_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_closes
BEGIN SELECT RAISE(ABORT,''release B FINAL close evidence retained''); END'),
 ('view','serial_pilot_release_b_final_close_intents','serial_pilot_release_b_final_close_intents',
  'CREATE VIEW serial_pilot_release_b_final_close_intents AS
SELECT r.operation_token,r.round_id,r.closed_at,n.admitted_at,n.stage_index,n.lease_token,n.lease_until,
  b.spreadsheet_id,b.job_id,b.expense_id,b.source_version,b.trace_id,b.epoch_id
FROM serial_pilot_release_b_final_closes r
JOIN serial_pilot_release_b_final_admissions n ON n.operation_token=r.operation_token AND n.admission_token=r.admission_token
  AND n.round_id=r.round_id AND n.lease_token=r.lease_token AND n.stage_index=r.stage_index
JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id'),
 ('trigger','serial_pilot_release_b_final_close_apply','serial_pilot_release_b_final_closes',
  'CREATE TRIGGER serial_pilot_release_b_final_close_apply
AFTER INSERT ON serial_pilot_release_b_final_closes
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
    THEN RAISE(ABORT,''release B FINAL close schema unverified'') END;
  UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.closed_at
    WHERE state=''ADMITTED'' AND verified_at IS NULL AND operation_token=NEW.operation_token
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
        AND i.epoch_id=stable_recovery_operations.epoch_id AND i.admitted_at=stable_recovery_operations.admitted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL close operation unapplied'') END;
  UPDATE stable_recovery_epochs SET state=''COMPLETE'',updated_at=NEW.closed_at
    WHERE state=''ARMED'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
      WHERE i.operation_token=NEW.operation_token AND i.epoch_id=stable_recovery_epochs.epoch_id
        AND i.spreadsheet_id=stable_recovery_epochs.spreadsheet_id AND i.expense_id=stable_recovery_epochs.target_key
        AND i.source_version=stable_recovery_epochs.target_version AND stable_recovery_epochs.target_type=''EXPENSE'')
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=stable_recovery_epochs.epoch_id AND o.state=''ADMITTED'');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL close epoch unapplied'') END;
  UPDATE sync_jobs SET status=''COMPLETED'',updated_at=NEW.closed_at,lease_token=NULL,lease_until=NULL
    WHERE status=''PROCESSING'' AND last_error IS NULL AND next_attempt_at IS NULL
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
        AND i.job_id=sync_jobs.job_id AND i.expense_id=sync_jobs.entity_key AND i.source_version=sync_jobs.entity_version
        AND i.trace_id=sync_jobs.trace_id AND sync_jobs.entity_type=''EXPENSE'' AND sync_jobs.attempt_count=i.stage_index+2
        AND sync_jobs.lease_token=i.lease_token AND sync_jobs.lease_until=i.lease_until AND sync_jobs.updated_at=i.admitted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL close job unapplied'') END;
  DELETE FROM stable_workbook_claims WHERE operation_token=NEW.operation_token AND state=''HELD'' AND phase=''SERIAL_PILOT_ADOPTED''
    AND review_reason IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i WHERE i.operation_token=NEW.operation_token
      AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND i.admitted_at=stable_workbook_claims.updated_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B FINAL close claim unapplied'') END;
END'),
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
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.prior_operation_token=OLD.operation_token
       AND i.prior_admitted_at=OLD.admitted_at AND i.admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.admitted_at
       AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.admitted_at
       AND i.closed_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END'),
 ('trigger','serial_pilot_release_b_epoch_update','stable_recovery_epochs',
  'CREATE TRIGGER serial_pilot_release_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN (''ARMED'',''REVIEW'') AND NEW.state IN (''ARMED'',''REVIEW'')))
 AND NOT (OLD.rowid=NEW.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_key=OLD.target_key AND NEW.target_version=OLD.target_version
   AND NEW.created_at=OLD.created_at AND ((OLD.state=''ARMED'' AND NEW.state=''REVIEW'') OR (OLD.state=''REVIEW'' AND NEW.state=''CLOSED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.epoch_id=OLD.epoch_id
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''REVIEW'' AND j.last_error=''ISSUE348_RELEASE_B_PARKED_UNADOPTED''
       AND j.updated_at=p.parked_at
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_type=''EXPENSE'' AND NEW.target_key=OLD.target_key
   AND NEW.target_version=OLD.target_version AND NEW.created_at=OLD.created_at
   AND OLD.state=''ARMED'' AND NEW.state=''COMPLETE''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state=''VERIFIED'' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.epoch_id=OLD.epoch_id AND i.spreadsheet_id=OLD.spreadsheet_id AND i.expense_id=OLD.target_key
       AND i.source_version=OLD.target_version AND i.closed_at=NEW.updated_at)
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=OLD.epoch_id AND o.state=''ADMITTED''))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END'),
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
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND NEW.attempt_count=OLD.attempt_count+1
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=i.prior_admitted_at
     JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=i.spreadsheet_id
       AND pace.last_admission_ms=CAST(round(unixepoch(i.admitted_at,''subsec'')*1000) AS INTEGER)
       AND pace.window_minute=CAST(unixepoch(i.admitted_at)/60 AS INTEGER) AND pace.reserved_units=52
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.entity_type=''EXPENSE'' AND OLD.attempt_count=i.stage_index+1 AND NEW.attempt_count=i.stage_index+2
       AND OLD.lease_token=i.prior_lease_token AND OLD.lease_until=i.prior_lease_until AND OLD.updated_at=i.prior_admitted_at
       AND NEW.lease_token=i.lease_token AND NEW.lease_until=i.lease_until AND NEW.updated_at=i.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_type=''EXPENSE'' AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.attempt_count=NEW.attempt_count
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state=''COMPLETE'' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state=''VERIFIED'' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     WHERE i.job_id=OLD.job_id AND i.expense_id=OLD.entity_key AND i.source_version=OLD.entity_version AND i.trace_id=OLD.trace_id
       AND OLD.attempt_count=i.stage_index+2 AND OLD.lease_token=i.lease_token AND OLD.lease_until=i.lease_until
       AND OLD.updated_at=i.admitted_at AND NEW.updated_at=i.closed_at))
BEGIN
  SELECT CASE WHEN NEW.status=''PROCESSING'' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,''release B job mutation fenced'') END;
END'),
 ('trigger','serial_pilot_release_b_final_admission_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_final_admission_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admissions n WHERE n.operation_token=OLD.operation_token)
 AND NOT (OLD.state=''HELD'' AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND OLD.review_reason IS NULL
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_intents i
     JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id
       AND e.state=''COMPLETE'' AND e.updated_at=i.closed_at
     JOIN stable_recovery_operations o ON o.operation_token=i.operation_token AND o.epoch_id=i.epoch_id
       AND o.state=''VERIFIED'' AND o.admitted_at=i.admitted_at AND o.verified_at=i.closed_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''COMPLETED'' AND j.attempt_count=i.stage_index+2
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.updated_at=i.closed_at
     WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.operation_token=OLD.operation_token AND i.admitted_at=OLD.updated_at))
BEGIN SELECT RAISE(ABORT,''release B FINAL claim fenced''); END'))
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_close_integrity AS
SELECT verified FROM serial_pilot_release_b_final_proof_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_catalogue);
