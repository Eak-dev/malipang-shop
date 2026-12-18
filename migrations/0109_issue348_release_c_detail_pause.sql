-- Pause one admitted DETAIL item and attach only its positively observed notice.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)='item_' AND substr(item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_pause_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_lineage AS
SELECT p.*,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  tabs.raw_sheet_id,tabs.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name
FROM serial_pilot_release_c_detail_transition p
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.notice_sheet_id=b.notice_sheet_id AND tabs.daily_sheet_id=b.daily_sheet_id
  AND tabs.raw_sheet_id=b.raw_sheet_id AND tabs.detail_sheet_id=b.detail_sheet_id
WHERE p.stage_index=1 AND p.next_stage='DETAIL' AND p.item_count>0 AND p.first_item_id=json_extract(p.plan_json,'$[0]');

-- Group the live hold predicates so Workerd can compile all nested D1 guards.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_lineage p
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=p.operation_token
    OR (q.sheet_id=p.detail_sheet_id AND substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_pending AS
SELECT p.* FROM serial_pilot_release_c_detail_pause_hold p
WHERE EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
  AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.operation_token=p.operation_token);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_detail_pause_pending p
JOIN serial_pilot_release_c_detail_pause_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.approved_at>=p.admitted_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR g.expires_at<=p.lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_spent AS
SELECT g.round_id,g.receipt_digest,g.plan_digest,g.operation_token,g.lease_token,g.stage_index,g.item_id,
  a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_pause_spends s
JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
  AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=a.operation_token
  AND g.mode='DISPATCH' AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_positive AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,
  s.attempt_token AS detail_pause_attempt_token,s.dispatch_token AS detail_pause_dispatch_token,s.pause_stamp AS detail_pause_stamp,
  s.request_body AS detail_pause_request_body,s.request_digest AS detail_pause_request_digest,
  s.dispatch_grant_digest AS detail_pause_dispatch_grant_digest,s.dispatch_fence AS detail_pause_dispatch_fence,
  g.grant_digest AS detail_pause_observer_grant_digest,g.external_fence_digest AS detail_pause_observer_fence
FROM serial_pilot_release_c_detail_pause_results r
JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_lineage p ON p.round_id=s.round_id AND p.operation_token=s.operation_token
  AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.lease_token=s.lease_token
  AND p.stage_index=s.stage_index AND p.first_item_id=s.item_id AND p.admitted_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_attached AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_positive p
WHERE p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index AND p.first_item_id=NEW.item_id AND p.admitted_at<=NEW.approved_at
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until AND NOT EXISTS(
       SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.operation_token=p.operation_token))
     OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spent s
       WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_grants
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p WHERE p.operation_token=NEW.operation_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.pause_stamp>p.raw_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find',p.raw_ready_status,'replacement','พักแก้ไฟล์','matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.raw_ready_stamp,'replacement',NEW.pause_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
     AND s.round_id=p.round_id AND s.receipt_digest=p.receipt_digest AND s.plan_digest=p.plan_digest
     AND s.lease_token=p.lease_token AND s.stage_index=p.stage_index AND s.item_id=p.first_item_id
   WHERE p.operation_token=NEW.operation_token AND p.mode='OBSERVE' AND p.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_detail_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=p.detail_pause_stamp,notice_identity=p.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_detail_pause_positive p WHERE p.operation_token=NEW.operation_token
      AND stable_workbook_claims.spreadsheet_id=p.spreadsheet_id AND stable_workbook_claims.operation_token=p.operation_token
      AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED'
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.created_at=p.reserved_at
      AND stable_workbook_claims.updated_at=p.admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL PAUSE claim unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,'release C DETAIL PAUSE evidence retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_detail_claim_update;
CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,'release C DETAIL claim fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_detail_admission_integrity;
CREATE VIEW serial_pilot_release_c_detail_admission_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_admission_grants','serial_pilot_release_c_detail_admission_grants',
  'CREATE TABLE serial_pilot_release_c_detail_admission_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  c_job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('table','serial_pilot_release_c_detail_plans','serial_pilot_release_c_detail_plans',
  'CREATE TABLE serial_pilot_release_c_detail_plans (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_admission_grants(grant_digest),
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)=''array'' AND length(plan_json)<=68001),
  plan_digest TEXT NOT NULL UNIQUE CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  item_count INTEGER GENERATED ALWAYS AS (json_array_length(plan_json)) STORED,
  first_item_id TEXT GENERATED ALWAYS AS (json_extract(plan_json,''$[0]'')) STORED,
  stage_index INTEGER GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 1 END) STORED,
  next_stage TEXT GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN ''DETAIL'' ELSE ''FINAL'' END) STORED,
  operation_token TEXT UNIQUE,
  lease_token TEXT UNIQUE,
  pacing_limit INTEGER,
  pacing_total_admissions INTEGER,
  admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at) IS admitted_at),
  lease_until TEXT,
  CHECK((item_count=0 AND first_item_id IS NULL AND operation_token IS NULL AND lease_token IS NULL
      AND pacing_limit IS NULL AND pacing_total_admissions IS NULL AND lease_until IS NULL)
    OR (item_count BETWEEN 1 AND 500 AND json_type(plan_json,''$[0]'')=''text''
      AND operation_token IS NOT NULL AND length(operation_token)=36 AND operation_token<>admission_token
      AND lease_token IS NOT NULL AND length(lease_token)=36 AND lease_token NOT IN (operation_token,admission_token)
      AND pacing_limit IS NOT NULL AND pacing_limit BETWEEN 52 AND 60 AND pacing_total_admissions IS NOT NULL
      AND pacing_total_admissions>2
      AND lease_until IS NOT NULL AND strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at,''+15 minutes'') IS lease_until))
) STRICT'),
 ('view','serial_pilot_release_c_detail_admission_scope','serial_pilot_release_c_detail_admission_scope',
  'CREATE VIEW serial_pilot_release_c_detail_admission_scope AS
SELECT h.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,
  t.ready_status AS raw_ready_status,t.ready_stamp AS raw_ready_stamp
FROM serial_pilot_release_c_raw_ready_hold h
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=h.round_id AND r.next_stage=''DETAIL''
JOIN serial_pilot_release_c_raw_ready_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive p WHERE p.round_id=h.round_id
  AND p.spreadsheet_id=h.spreadsheet_id AND p.raw_ready_digest=r.ready_digest AND p.raw_proof_digest=h.raw_proof_digest
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_ready_dispatch_token=r.dispatch_token)'),
 ('view','serial_pilot_release_c_detail_admission_authority','serial_pilot_release_c_detail_admission_authority',
  'CREATE VIEW serial_pilot_release_c_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_admission_scope p
JOIN serial_pilot_release_c_detail_admission_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.ready_digest=p.raw_ready_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.approved_at>=p.raw_ready_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_transition','serial_pilot_release_c_detail_transition',
  'CREATE VIEW serial_pilot_release_c_detail_transition AS
SELECT plan.*,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.origin_notice_identity,b.notice_style_digest,
  reserved.c_job_id,reserved.c_expense_id,reserved.c_epoch_id,reserved.c_claim_token,reserved.c_source_revision,
  reserved.c_source_digest,reserved.reserved_at,origin.c_trace_id,
  raw.operation_token AS raw_operation_token,raw.lease_token AS raw_lease_token,raw.lease_until AS raw_lease_until,
  raw.admitted_at AS raw_admitted_at,raw.receipt_digest AS raw_receipt_digest,raw.pacing_total_admissions AS raw_pacing_total_admissions,
  CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,
  paused.verified_at AS raw_pause_verified_at,t.pause_stamp AS raw_pause_stamp,paused.pause_digest AS raw_pause_digest,
  r.verified_at AS raw_ready_verified_at,ready.ready_status AS raw_ready_status,ready.ready_stamp AS raw_ready_stamp,
  q.proof_digest AS raw_proof_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_plans plan
JOIN serial_pilot_release_c_detail_admission_grants g ON g.grant_digest=plan.grant_digest AND g.round_id=plan.round_id
  AND g.ready_digest=plan.ready_digest AND g.approved_at<=plan.admitted_at AND plan.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR plan.admitted_at<=g.revoked_at)
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=plan.round_id AND r.ready_digest=plan.ready_digest
  AND r.next_stage=''DETAIL'' AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_c_raw_ready_attempts ready ON ready.round_id=r.round_id AND ready.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_raw_proofs q ON q.round_id=r.round_id AND q.verified_at<=ready.prepared_at
JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=r.round_id
  AND raw.operation_token=g.raw_operation_token AND raw.lease_token=g.raw_lease_token
JOIN serial_pilot_release_c_raw_pause_results paused ON paused.round_id=raw.round_id AND raw.admitted_at<=paused.verified_at
  AND paused.verified_at<=q.verified_at
JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=paused.round_id AND t.attempt_token=paused.attempt_token
JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_job_id=g.c_job_id
JOIN serial_pilot_release_c_after_b_grants origin ON origin.grant_digest=reserved.grant_digest AND origin.round_id=reserved.round_id
  AND origin.c_job_id=reserved.c_job_id AND origin.c_expense_id=reserved.c_expense_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=reserved.round_id'),
 ('view','serial_pilot_release_c_detail_order','serial_pilot_release_c_detail_order',
  'CREATE VIEW serial_pilot_release_c_detail_order AS
SELECT p.round_id,p.ready_digest,p.plan_digest,p.receipt_digest,CAST(i.key AS INTEGER)+1 AS stage_index,i.value AS item_id
FROM serial_pilot_release_c_detail_transition p JOIN json_each(p.plan_json) i
WHERE i.type=''text'''),
 ('view','serial_pilot_release_c_detail_initial','serial_pilot_release_c_detail_initial',
  'CREATE VIEW serial_pilot_release_c_detail_initial AS
SELECT p.*
FROM serial_pilot_release_c_detail_transition p
WHERE p.next_stage=''DETAIL''
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id AND s.fingerprint=p.incident_fingerprint
      AND s.source_revision=p.c_source_revision)
  AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
    AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))'),
 ('view','serial_pilot_release_c_empty_detail_final_cursors','serial_pilot_release_c_empty_detail_final_cursors',
  'CREATE VIEW serial_pilot_release_c_empty_detail_final_cursors AS
SELECT t.*
FROM serial_pilot_release_c_detail_transition t
WHERE t.next_stage=''FINAL''
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=t.round_id
    AND p.raw_ready_digest=t.ready_digest AND p.raw_operation_token=t.raw_operation_token AND p.raw_lease_token=t.raw_lease_token)'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_guard','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.c_job_id=NEW.c_job_id AND p.raw_ready_digest=NEW.ready_digest AND p.raw_ready_verified_at<=NEW.approved_at
   AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id))
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_update','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_no_delete','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_admission_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_guard','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.plan_digest=NEW.plan_digest OR a.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.raw_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR NEW.pacing_total_admissions=p.raw_pacing_total_admissions+1)
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
        AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.c_expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>''item_''
         OR substr(item.item_id,6) GLOB ''*[^a-zA-Z0-9_-]*'' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
           AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL admission unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_apply','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_apply
AFTER INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.item_count>0
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id
      AND stable_sheet_pacing.spreadsheet_id=t.spreadsheet_id AND stable_sheet_pacing.last_admission_ms=t.raw_pacing_admitted_ms
      AND stable_sheet_pacing.window_minute=CAST(unixepoch(t.raw_admitted_at)/60 AS INTEGER)
      AND stable_sheet_pacing.total_admissions=t.raw_pacing_total_admissions AND stable_sheet_pacing.reserved_units=52
      AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER)
        THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL pacing unapplied'') END;
  UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND sync_jobs.job_id=t.c_job_id
      AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=2 AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
      AND sync_jobs.lease_token=t.raw_lease_token AND sync_jobs.lease_until=t.raw_lease_until AND sync_jobs.updated_at=t.raw_admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=t.spreadsheet_id
      AND stable_workbook_claims.operation_token=t.raw_operation_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.review_reason IS NULL
      AND stable_workbook_claims.notice_stamp=t.raw_pause_stamp AND stable_workbook_claims.notice_identity=t.origin_notice_identity
      AND stable_workbook_claims.created_at=t.reserved_at AND stable_workbook_claims.updated_at=t.raw_pause_verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL claim unapplied'') END;
  UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_recovery_operations.epoch_id=t.c_epoch_id
      AND stable_recovery_operations.operation_token=t.raw_operation_token AND stable_recovery_operations.state=''ADMITTED''
      AND stable_recovery_operations.admitted_at=t.raw_admitted_at AND stable_recovery_operations.verified_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL predecessor unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,t.c_epoch_id,''ADMITTED'',NEW.admitted_at FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_admission_no_update','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,''release C DETAIL plan immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_no_delete','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,''release C DETAIL plan immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=a.operation_token
    AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id)))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at IS NULL
     WHERE t.next_stage=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.raw_operation_token=OLD.operation_token
       AND t.operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.raw_pause_verified_at=OLD.updated_at
       AND t.admitted_at=NEW.updated_at AND t.raw_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_no_operation_update','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PENDING'' AND j.attempt_count=1
       AND j.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
     WHERE a.c_claim_token=OLD.operation_token AND a.c_epoch_id=OLD.epoch_id AND a.adopted_at=OLD.admitted_at
       AND r.verified_at=NEW.verified_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     WHERE t.next_stage=''DETAIL'' AND t.raw_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.raw_admitted_at=OLD.admitted_at AND t.admitted_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_raw_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_pause_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_pause_grants','serial_pilot_release_c_detail_pause_grants',
  'CREATE TABLE serial_pilot_release_c_detail_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_attempts','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_pause_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_spends','serial_pilot_release_c_detail_pause_spends',
  'CREATE TABLE serial_pilot_release_c_detail_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_results','serial_pilot_release_c_detail_pause_results',
  'CREATE TABLE serial_pilot_release_c_detail_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_pause_lineage','serial_pilot_release_c_detail_pause_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_pause_lineage AS
SELECT p.*,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  tabs.raw_sheet_id,tabs.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name
FROM serial_pilot_release_c_detail_transition p
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.notice_sheet_id=b.notice_sheet_id AND tabs.daily_sheet_id=b.daily_sheet_id
  AND tabs.raw_sheet_id=b.raw_sheet_id AND tabs.detail_sheet_id=b.detail_sheet_id
WHERE p.stage_index=1 AND p.next_stage=''DETAIL'' AND p.item_count>0 AND p.first_item_id=json_extract(p.plan_json,''$[0]'')'),
 ('view','serial_pilot_release_c_detail_pause_hold','serial_pilot_release_c_detail_pause_hold',
  'CREATE VIEW serial_pilot_release_c_detail_pause_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=p.operation_token
    OR (q.sheet_id=p.detail_sheet_id AND substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_pause_pending','serial_pilot_release_c_detail_pause_pending',
  'CREATE VIEW serial_pilot_release_c_detail_pause_pending AS
SELECT p.* FROM serial_pilot_release_c_detail_pause_hold p
WHERE EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
  AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.operation_token=p.operation_token)'),
 ('view','serial_pilot_release_c_detail_pause_authority','serial_pilot_release_c_detail_pause_authority',
  'CREATE VIEW serial_pilot_release_c_detail_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_detail_pause_pending p
JOIN serial_pilot_release_c_detail_pause_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.approved_at>=p.admitted_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_pause_spent','serial_pilot_release_c_detail_pause_spent',
  'CREATE VIEW serial_pilot_release_c_detail_pause_spent AS
SELECT g.round_id,g.receipt_digest,g.plan_digest,g.operation_token,g.lease_token,g.stage_index,g.item_id,
  a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_pause_spends s
JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
  AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=a.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_pause_positive','serial_pilot_release_c_detail_pause_positive',
  'CREATE VIEW serial_pilot_release_c_detail_pause_positive AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,
  s.attempt_token AS detail_pause_attempt_token,s.dispatch_token AS detail_pause_dispatch_token,s.pause_stamp AS detail_pause_stamp,
  s.request_body AS detail_pause_request_body,s.request_digest AS detail_pause_request_digest,
  s.dispatch_grant_digest AS detail_pause_dispatch_grant_digest,s.dispatch_fence AS detail_pause_dispatch_fence,
  g.grant_digest AS detail_pause_observer_grant_digest,g.external_fence_digest AS detail_pause_observer_fence
FROM serial_pilot_release_c_detail_pause_results r
JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_lineage p ON p.round_id=s.round_id AND p.operation_token=s.operation_token
  AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.lease_token=s.lease_token
  AND p.stage_index=s.stage_index AND p.first_item_id=s.item_id AND p.admitted_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_pause_attached','serial_pilot_release_c_detail_pause_attached',
  'CREATE VIEW serial_pilot_release_c_detail_pause_attached AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_positive p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_guard','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index AND p.first_item_id=NEW.item_id AND p.admitted_at<=NEW.approved_at
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until AND NOT EXISTS(
       SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.operation_token=p.operation_token))
     OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spent s
       WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_update','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_no_delete','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_guard','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p WHERE p.operation_token=NEW.operation_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.pause_stamp>p.raw_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.raw_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.raw_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_guard','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_guard','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
     AND s.round_id=p.round_id AND s.receipt_digest=p.receipt_digest AND s.plan_digest=p.plan_digest
     AND s.lease_token=p.lease_token AND s.stage_index=p.stage_index AND s.item_id=p.first_item_id
   WHERE p.operation_token=NEW.operation_token AND p.mode=''OBSERVE'' AND p.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_apply','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_detail_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=p.detail_pause_stamp,notice_identity=p.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_detail_pause_positive p WHERE p.operation_token=NEW.operation_token
      AND stable_workbook_claims.spreadsheet_id=p.spreadsheet_id AND stable_workbook_claims.operation_token=p.operation_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.created_at=p.reserved_at
      AND stable_workbook_claims.updated_at=p.admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL PAUSE claim unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_no_update','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_no_delete','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_no_update','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_no_delete','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_no_update','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_no_delete','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_admission_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));
