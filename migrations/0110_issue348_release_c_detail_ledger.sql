-- First ordered C DETAIL request. A spent capability never authorizes replay.

-- Store exact definitions as rows so guard statements do not compile the full SQL catalogue.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_ledger_catalogue (
  revision INTEGER NOT NULL CHECK(revision IN (110,115,122,1221,1231,1232)),
  kind TEXT NOT NULL CHECK(kind IN ('table','view','trigger')),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  ddl TEXT NOT NULL,
  PRIMARY KEY (revision,kind,name)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_catalogue_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_catalogue
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger catalogue is immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_catalogue_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_catalogue
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger catalogue is immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_catalogue_no_replace
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_catalogue
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_catalogue old
  WHERE old.revision=NEW.revision AND old.kind=NEW.kind AND old.name=NEW.name)
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_catalogue old
    WHERE old.revision=NEW.revision AND old.kind=NEW.kind AND old.name=NEW.name
      AND old.subject=NEW.subject AND old.ddl=NEW.ddl)
    THEN RAISE(IGNORE) ELSE RAISE(ABORT,'release C DETAIL ledger catalogue is immutable') END;
END;
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_pause_results(pause_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)='item_' AND substr(item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_ledger_preparations (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB '*[^a-f0-9]*'),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id>=0),
  detail_sheet_name TEXT NOT NULL CHECK(length(detail_sheet_name)>0),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)='item_' AND substr(item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  entity_id TEXT GENERATED ALWAYS AS(c_expense_id||'|'||item_id) STORED,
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

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_ledger_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_ledger_preparations(operation_token),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

-- Keep the shallow typed preparation independent of the prior physical proof joins.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_prepared_rows AS
SELECT d.*,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,e.rowid AS ledger_evidence_rowid,
  j.state AS ledger_state,j.updated_at AS ledger_journal_updated_at
FROM serial_pilot_release_c_detail_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
  AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type='EXPENSE' AND j.entity_id=d.entity_id
  AND j.projection='DETAIL' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token
  AND ((j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at) OR (j.state='VERIFIED' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.entity_id
  AND e.projection='DETAIL' AND e.operation_kind='CONFIRM' AND e.sheet_id=d.detail_sheet_id AND e.sheet_name=d.detail_sheet_name
  AND e.source_version=1 AND e.operation_token=d.operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_lineage AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,t.pause_stamp AS detail_pause_stamp
FROM serial_pilot_release_c_detail_pause_lineage p
JOIN serial_pilot_release_c_detail_pause_results r ON r.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_pause_attempts t ON t.operation_token=p.operation_token AND t.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
  AND observer.round_id=p.round_id AND observer.receipt_digest=p.receipt_digest AND observer.plan_digest=p.plan_digest
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.stage_index=p.stage_index
  AND observer.item_id=p.first_item_id AND observer.mode='OBSERVE' AND observer.observer_attempt_token=t.attempt_token
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_retained AS
SELECT p.*,d.entity_id AS ledger_entity_id,d.grant_digest AS ledger_grant_digest,g.external_fence_digest AS ledger_fence,
  g.expires_at AS ledger_grant_expires_at,g.revoked_at AS ledger_grant_revoked_at,
  d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,d.reservation_marker AS ledger_reservation_marker,
  d.marker AS ledger_marker,d.target_row AS ledger_target_row,d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,d.ledger_state,d.ledger_journal_updated_at,
  d.ledger_marker_rowid,d.ledger_journal_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_detail_ledger_retained p
JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=p.operation_token AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND p.ledger_prepared_at<=s.started_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at);

-- Group the immutable and live checks for the Workerd expression-depth limit.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_scope AS
SELECT p.*,d.prepare_token AS ledger_prepare_token,d.grant_digest AS prepared_grant_digest
FROM serial_pilot_release_c_detail_ledger_lineage p
LEFT JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id AND d.ledger_state='IN_FLIGHT'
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
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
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
    AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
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
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3)
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations x
    WHERE x.operation_token=p.operation_token));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_authority AS
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_c_detail_ledger_scope p
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest AND g.operation_token=p.operation_token
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (p.prepared_grant_digest IS NULL OR p.prepared_grant_digest=g.grant_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
   AND p.detail_pause_digest=NEW.pause_digest AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
   AND p.first_item_id=NEW.item_id AND p.detail_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until
   AND p.ledger_prepare_token IS NULL)
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_grants
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_preparations
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index OR d.grant_digest=NEW.grant_digest
   OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest,ledger_prepare_token,spreadsheet_id,c_expense_id,c_source_digest,
       lease_token,stage_index,first_item_id,detail_sheet_id,detail_sheet_name
     FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p CROSS JOIN (SELECT CASE WHEN NEW.write_mode='REPLACE' THEN json_extract(NEW.request_body,'$.requests[0].findReplace.replacement')
     ELSE json_extract(NEW.request_body,'$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue') END AS payload) body
   WHERE (p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.ledger_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.lease_token=p.lease_token AND NEW.stage_index=p.stage_index AND NEW.item_id=p.first_item_id
     AND NEW.detail_sheet_id=p.detail_sheet_id AND NEW.detail_sheet_name=p.detail_sheet_name)
     AND (typeof(body.payload)='text' AND substr(body.payload,-37)='␟'||NEW.marker
       AND substr(body.payload,1,length('MPL1␟DETAIL␟'||p.c_expense_id||'␟'||p.first_item_id||'␟1␟CONFIRMED␟␟␟s:'||p.first_item_id||'␟s:'||p.c_expense_id||'␟'))
         ='MPL1␟DETAIL␟'||p.c_expense_id||'␟'||p.first_item_id||'␟1␟CONFIRMED␟␟␟s:'||p.first_item_id||'␟s:'||p.c_expense_id||'␟')
     AND ((NEW.write_mode='REPLACE' AND NEW.request_body=json_object('requests',json_array(
       json_object('findReplace',json_object('range',json_object('sheetId',p.detail_sheet_id,'startRowIndex',NEW.target_row-1,
         'endRowIndex',NEW.target_row,'startColumnIndex',25,'endColumnIndex',26),'find',NEW.reservation_marker,'replacement',body.payload,
         'matchCase',json('true'),'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
       OR (NEW.write_mode='APPEND' AND NEW.request_body=json_set('{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6)=\"CANCELLED\",INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,8),IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),3,9999),\"\")),\"\"),\"\")"}},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}',
         '$.requests[0].appendCells.sheetId',p.detail_sheet_id,'$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue',body.payload))))
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger preparation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_detail_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.detail_sheet_id,NEW.reservation_marker,NEW.entity_id,1,NEW.operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL marker unapplied') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,'EXPENSE',NEW.entity_id,'DETAIL',NEW.detail_sheet_id,NEW.detail_sheet_name,1,
      NEW.c_source_digest,NEW.operation_token,'IN_FLIGHT',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL journal unapplied') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.entity_id,'DETAIL','CONFIRM',NEW.detail_sheet_id,NEW.detail_sheet_name,1,NEW.operation_token,
      NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL evidence unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT operation_token,ledger_grant_digest FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_ledger_prepared_rows d
     ON d.operation_token=p.operation_token AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.ledger_state='IN_FLIGHT'
     AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_marker_insert_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations origin
   WHERE substr(NEW.entity_id,1,length(origin.c_expense_id)+1)=origin.c_expense_id||'|')
 )
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger marker fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_projection_insert_fence
BEFORE INSERT ON stable_projection_writes
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=d.entity_id
     AND NEW.projection='DETAIL' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state='IN_FLIGHT' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger projection fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_ledger_evidence_insert_fence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type='EXPENSE' AND j.entity_id=d.entity_id
     AND j.projection='DETAIL' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection='DETAIL'
     AND NEW.operation_kind='CONFIRM' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,'release C DETAIL ledger evidence fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_no_projection;
CREATE TRIGGER serial_pilot_release_c_after_b_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type='EXPENSE' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  OR EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid AND j.operation_token=p.c_claim_token))
 AND NOT (NEW.entity_type='EXPENSE' AND NEW.projection='DAILY' AND NEW.source_version=1 AND NEW.state='IN_FLIGHT'
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid OR j.operation_token=NEW.operation_token)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
       AND m.marker=d.marker AND m.entity_id=a.c_expense_id AND m.operation_token=d.c_claim_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.sheet_name=a.daily_sheet_name
       AND NEW.entity_id=a.c_expense_id AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.c_claim_token
       AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection='EXPENSE_RAW' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state='IN_FLIGHT' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=d.entity_id
     AND NEW.projection='DETAIL' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state='IN_FLIGHT' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release C provider projection fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_no_ledger_evidence;
CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type='EXPENSE' AND j.entity_id=d.c_expense_id
       AND j.projection='EXPENSE_RAW' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection='EXPENSE_RAW'
       AND NEW.operation_kind='CONFIRM' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type='EXPENSE' AND j.entity_id=d.entity_id
     AND j.projection='DETAIL' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection='DETAIL'
     AND NEW.operation_kind='CONFIRM' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release C provider evidence fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_ledger_catalogue;
CREATE VIEW serial_pilot_release_c_raw_ledger_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_ledger_grants','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_pause_results(round_id),
  raw_receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(receipt_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_pause_results(pause_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_raw_ledger_preparations','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_preparations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  raw_sheet_id INTEGER NOT NULL CHECK(raw_sheet_id>=0),
  raw_sheet_name TEXT NOT NULL CHECK(length(raw_sheet_name)>0),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB ''*[^a-f0-9]*''),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker=''LWC_''||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode=''REPLACE'' AND target_row<=before_rows
      AND substr(reservation_marker,1,length(''MPL1_EMPTY_''||target_row||''_''))=''MPL1_EMPTY_''||target_row||''_''
      AND length(reservation_marker)=length(''MPL1_EMPTY_''||target_row||''_'')+32
      AND substr(reservation_marker,-32) NOT GLOB ''*[^a-f0-9]*'')
    OR (write_mode=''APPEND'' AND target_row=before_rows+1 AND reservation_marker=''MPL1_APPEND_''||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,''$.requests'') IS ''array''
    AND json_array_length(request_body,''$.requests'')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_ledger_spends','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ledger_preparations(round_id),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_ledger_lineage','serial_pilot_release_c_raw_ledger_lineage',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.incident_fingerprint,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.marker AS daily_marker,p.journal_rowid AS daily_journal_rowid,
  p.proof_digest,p.preimage_digest,p.c_ready_digest,p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,
  p.raw_pause_attempt_token,p.raw_pause_dispatch_token,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit
FROM serial_pilot_release_c_raw_pause_positive p'),
 ('view','serial_pilot_release_c_raw_ledger_retained','serial_pilot_release_c_raw_ledger_retained',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_retained AS
SELECT p.*,d.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence,g.approved_at AS ledger_grant_approved_at,g.expires_at AS ledger_grant_expires_at,
  g.revoked_at AS ledger_grant_revoked_at,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,
  d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,
  d.prepared_at AS ledger_prepared_at,j.state AS ledger_state,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,
  e.rowid AS ledger_evidence_rowid
FROM serial_pilot_release_c_raw_ledger_lineage p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
  AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest
  AND d.raw_sheet_id=p.raw_sheet_id AND d.raw_sheet_name=p.raw_sheet_name
  AND d.raw_operation_token=p.raw_operation_token AND d.raw_lease_token=p.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.raw_receipt_digest=p.raw_receipt_digest AND g.operation_token=p.raw_operation_token
  AND g.lease_token=p.raw_lease_token AND g.pause_digest=p.raw_pause_digest
  AND g.approved_at>=p.raw_pause_verified_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.raw_lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
  AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
  AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token
  AND ((j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at) OR (j.state=''VERIFIED'' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.c_expense_id
  AND e.projection=''EXPENSE_RAW'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.raw_sheet_id AND e.sheet_name=d.raw_sheet_name
  AND e.source_version=1 AND e.operation_token=d.raw_operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 ('view','serial_pilot_release_c_raw_ledger_spent','serial_pilot_release_c_raw_ledger_spent',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_raw_ledger_retained p
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=p.round_id AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND s.started_at>=p.ledger_prepared_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at)'),
 ('view','serial_pilot_release_c_raw_ledger_hold','serial_pilot_release_c_raw_ledger_hold',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_hold AS
SELECT reserved.round_id,b.spreadsheet_id,reserved.c_job_id,reserved.c_expense_id,origin.c_trace_id,reserved.c_source_revision,
  reserved.c_source_digest,reserved.c_claim_token,reserved.c_epoch_id,b.posting_month,b.incident_fingerprint,
  b.origin_notice_identity,b.notice_style_digest,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  tabs.raw_sheet_id,tabs.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name,day.marker,day.target_row,day.before_rows,
  day.before_digest,day.payload_digest,seal.journal_rowid,seal.proof_digest,seal.preimage_digest,ready.ready_digest AS c_ready_digest,
  raw.receipt_digest AS raw_receipt_digest,paused.pause_digest AS raw_pause_digest,notice.pause_stamp AS raw_pause_stamp,
  paused.verified_at AS raw_pause_verified_at,raw.operation_token AS raw_operation_token,raw.lease_token AS raw_lease_token,
  raw.lease_until AS raw_lease_until,raw.admitted_at AS raw_admitted_at,
  CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,
  raw.pacing_total_admissions AS raw_pacing_total_admissions,raw.pacing_limit AS raw_pacing_limit
FROM serial_pilot_release_c_after_b_reservations reserved
JOIN serial_pilot_release_c_after_b_grants origin ON origin.grant_digest=reserved.grant_digest AND origin.round_id=reserved.round_id
  AND origin.c_job_id=reserved.c_job_id AND origin.c_expense_id=reserved.c_expense_id
  AND origin.c_source_revision=reserved.c_source_revision AND origin.c_source_digest=reserved.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=reserved.round_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.notice_sheet_id=b.notice_sheet_id AND tabs.daily_sheet_id=b.daily_sheet_id
  AND tabs.raw_sheet_id=b.raw_sheet_id AND tabs.detail_sheet_id=b.detail_sheet_id
JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
  AND adopted.c_job_id=reserved.c_job_id AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
JOIN serial_pilot_release_c_daily_preparations day ON day.round_id=adopted.round_id AND day.adoption_digest=adopted.adoption_digest
  AND day.lease_token=adopted.lease_token AND day.c_claim_token=adopted.c_claim_token
  AND day.c_source_revision=reserved.c_source_revision AND day.c_source_digest=reserved.c_source_digest
JOIN serial_pilot_release_c_daily_proofs seal ON seal.round_id=day.round_id AND seal.request_digest=day.request_digest
JOIN serial_pilot_release_c_daily_ready_results ready ON ready.round_id=seal.round_id AND ready.next_stage=''EXPENSE_RAW''
  AND ready.verified_at>=seal.verified_at
JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=ready.round_id AND raw.admitted_at>=ready.verified_at
  AND raw.pacing_total_admissions=adopted.pacing_total_admissions+1
JOIN serial_pilot_release_c_raw_grants grant ON grant.grant_digest=raw.grant_digest AND grant.round_id=raw.round_id
  AND grant.c_job_id=reserved.c_job_id AND grant.ready_digest=ready.ready_digest
JOIN serial_pilot_release_c_raw_pause_results paused ON paused.round_id=raw.round_id
  AND paused.verified_at>=raw.admitted_at AND paused.verified_at<raw.lease_until
JOIN serial_pilot_release_c_raw_pause_attempts notice ON notice.round_id=paused.round_id AND notice.attempt_token=paused.attempt_token
JOIN serial_pilot_release_c_raw_pause_spends spent ON spent.round_id=paused.round_id AND spent.attempt_token=paused.attempt_token
  AND spent.dispatch_token=paused.dispatch_token AND spent.request_digest=notice.request_digest
  AND spent.started_at>=notice.prepared_at AND spent.started_at<=paused.verified_at
WHERE b.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=reserved.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=reserved.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants g WHERE g.grant_digest=paused.observation_grant_digest
    AND g.round_id=paused.round_id AND g.mode=''OBSERVE'' AND g.observer_attempt_token=notice.attempt_token
    AND g.raw_receipt_digest=raw.receipt_digest AND g.raw_operation_token=raw.operation_token AND g.raw_lease_token=raw.lease_token)
  AND EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=seal.journal_rowid AND j.spreadsheet_id=b.spreadsheet_id
    AND j.entity_type=''EXPENSE'' AND j.entity_id=reserved.c_expense_id AND j.projection=''DAILY'' AND j.source_version=1
    AND j.sheet_id=tabs.daily_sheet_id AND j.sheet_name=tabs.daily_sheet_name AND j.source_digest=reserved.c_source_digest
    AND j.operation_token=adopted.c_claim_token AND j.state=''VERIFIED'' AND j.updated_at=seal.verified_at)
  AND EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=b.spreadsheet_id AND i.entity_type=''EXPENSE''
    AND i.entity_id=reserved.c_expense_id AND i.projection=''DAILY'' AND i.sheet_id=tabs.daily_sheet_id AND i.sheet_name=tabs.daily_sheet_name
    AND i.source_version=1 AND i.source_digest=reserved.c_source_digest AND i.preimage_width=day.before_columns
    AND i.preimage_digest=seal.preimage_digest AND i.created_at=seal.verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=reserved.c_epoch_id AND e.spreadsheet_id=b.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=reserved.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.c_epoch_id AND o.operation_token=adopted.c_claim_token
    AND o.state=''VERIFIED'' AND o.admitted_at=adopted.adopted_at AND o.verified_at=ready.verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.c_epoch_id AND o.operation_token=raw.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=raw.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=reserved.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=reserved.c_expense_id
    AND j.entity_version=1 AND j.trace_id=origin.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=raw.admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=raw.lease_token AND j.lease_until=raw.lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=raw.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=paused.verified_at
    AND c.notice_stamp=notice.pause_stamp AND c.notice_identity=b.origin_notice_identity AND c.created_at=reserved.reserved_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=b.spreadsheet_id AND s.reserved_units=52
    AND s.last_admission_ms=CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER)
    AND s.window_minute=CAST(unixepoch(raw.admitted_at)/60 AS INTEGER) AND s.total_admissions=raw.pacing_total_admissions)'),
 ('view','serial_pilot_release_c_raw_ledger_scope','serial_pilot_release_c_raw_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,
  p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit,
  d.grant_digest AS prepared_grant_digest,d.prepare_token AS ledger_prepare_token,d.request_digest AS ledger_request_digest
FROM serial_pilot_release_c_raw_ledger_hold p
LEFT JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.operation_token=d.raw_operation_token AND q.spreadsheet_id=d.spreadsheet_id
      AND q.entity_type=''EXPENSE'' AND q.entity_id=d.c_expense_id AND q.projection=''EXPENSE_RAW'' AND q.source_version=1
      AND q.sheet_id=d.raw_sheet_id AND q.sheet_name=d.raw_sheet_name AND q.source_digest=d.c_source_digest
      AND q.state=''IN_FLIGHT'' AND q.updated_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_ledger_authority','serial_pilot_release_c_raw_ledger_authority',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_authority AS
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_c_raw_ledger_scope p
JOIN serial_pilot_release_c_raw_ledger_grants g ON g.round_id=p.round_id AND g.raw_receipt_digest=p.raw_receipt_digest
  AND g.pause_digest=p.raw_pause_digest AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token
  AND p.raw_pause_verified_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (p.prepared_grant_digest IS NULL OR p.prepared_grant_digest=g.grant_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_ledger_prepared_rows','serial_pilot_release_c_raw_ledger_prepared_rows',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_prepared_rows AS
SELECT d.round_id,d.grant_digest,d.prepare_token,d.request_digest,d.prepared_at
FROM serial_pilot_release_c_raw_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
  AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes p ON p.spreadsheet_id=d.spreadsheet_id AND p.entity_type=''EXPENSE'' AND p.entity_id=d.c_expense_id
  AND p.projection=''EXPENSE_RAW'' AND p.sheet_id=d.raw_sheet_id AND p.sheet_name=d.raw_sheet_name AND p.source_version=1
  AND p.source_digest=d.c_source_digest AND p.operation_token=d.raw_operation_token AND p.state=''IN_FLIGHT'' AND p.updated_at=d.prepared_at
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.c_expense_id
  AND e.projection=''EXPENSE_RAW'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.raw_sheet_id AND e.sheet_name=d.raw_sheet_name
  AND e.source_version=1 AND e.operation_token=d.raw_operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_guard','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_scope p WHERE p.round_id=NEW.round_id
   AND p.ledger_prepare_token IS NULL AND p.raw_receipt_digest=NEW.raw_receipt_digest AND p.raw_operation_token=NEW.operation_token
   AND p.raw_lease_token=NEW.lease_token AND p.raw_pause_digest=NEW.pause_digest
   AND p.raw_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until)
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_update','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.raw_receipt_digest<>NEW.raw_receipt_digest OR OLD.lease_token<>NEW.lease_token OR OLD.operation_token<>NEW.operation_token
 OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_no_delete','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_grants
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_guard','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.round_id=NEW.round_id
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_authority p
   CROSS JOIN (SELECT CASE WHEN NEW.write_mode=''REPLACE'' THEN json_extract(NEW.request_body,''$.requests[0].findReplace.replacement'')
     ELSE json_extract(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'') END AS payload) body
   WHERE p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.ledger_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.raw_operation_token=p.raw_operation_token AND NEW.raw_lease_token=p.raw_lease_token
     AND NEW.raw_sheet_id=p.raw_sheet_id AND NEW.raw_sheet_name=p.raw_sheet_name
     AND typeof(body.payload)=''text'' AND substr(body.payload,-37)=''␟''||NEW.marker
     AND substr(body.payload,1,length(''MPL1␟EXPENSE_RAW␟''||p.c_expense_id||''␟␟1␟CONFIRMED␟␟␟s:''||p.c_expense_id||''␟''))
       =''MPL1␟EXPENSE_RAW␟''||p.c_expense_id||''␟␟1␟CONFIRMED␟␟␟s:''||p.c_expense_id||''␟''
     AND ((NEW.write_mode=''REPLACE'' AND NEW.request_body=json_object(''requests'',json_array(
       json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.raw_sheet_id,''startRowIndex'',NEW.target_row-1,
         ''endRowIndex'',NEW.target_row,''startColumnIndex'',25,''endColumnIndex'',26),''find'',NEW.reservation_marker,''replacement'',body.payload,
         ''matchCase'',json(''true''),''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
       OR (NEW.write_mode=''APPEND'' AND NEW.request_body=json_set(''{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,25),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,25),3,9999),\"\"),\"\"),\"\")"}},{},{},{},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}'',
         ''$.requests[0].appendCells.sheetId'',p.raw_sheet_id,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'',body.payload))))
BEGIN SELECT RAISE(ABORT,''release C RAW ledger preparation unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_apply','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_raw_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.raw_sheet_id,NEW.reservation_marker,NEW.c_expense_id,1,NEW.raw_operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,''EXPENSE'',NEW.c_expense_id,''EXPENSE_RAW'',NEW.raw_sheet_id,NEW.raw_sheet_name,1,
      NEW.c_source_digest,NEW.raw_operation_token,''IN_FLIGHT'',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW journal unapplied'') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.c_expense_id,''EXPENSE_RAW'',''CONFIRM'',NEW.raw_sheet_id,NEW.raw_sheet_name,1,
      NEW.raw_operation_token,NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW evidence unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_guard','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest FROM serial_pilot_release_c_raw_ledger_authority WHERE round_id=NEW.round_id
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_raw_ledger_prepared_rows d
     ON d.round_id=p.round_id AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW ledger spend unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_journal_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_journal_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM stable_projection_writes j JOIN serial_pilot_release_c_raw_ledger_preparations d
  ON d.spreadsheet_id=j.spreadsheet_id AND d.c_expense_id=j.entity_id AND d.raw_operation_token=j.operation_token
  WHERE j.rowid IN(OLD.rowid,NEW.rowid) AND j.entity_type=''EXPENSE'' AND j.projection=''EXPENSE_RAW'')
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C RAW journal retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_no_update','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_no_delete','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_no_update','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_no_delete','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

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
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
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

DROP VIEW IF EXISTS serial_pilot_release_c_after_b_catalogue;
CREATE VIEW serial_pilot_release_c_after_b_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_after_b_grants','serial_pilot_release_c_after_b_grants',
  'CREATE TABLE serial_pilot_release_c_after_b_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_reservations(round_id),
  b_close_token TEXT REFERENCES serial_pilot_release_b_final_closes(close_token),
  b_close_digest TEXT REFERENCES serial_pilot_release_b_final_closes(close_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  c_job_id TEXT NOT NULL,
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_trace_id TEXT NOT NULL CHECK(length(c_trace_id)>0),
  c_updated_at TEXT NOT NULL CHECK(length(c_updated_at)>0),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND b_close_token IS NOT NULL AND b_close_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND b_close_token IS NULL AND b_close_digest IS NULL))
) STRICT'),
 ('table','serial_pilot_release_c_after_b_reservations','serial_pilot_release_c_after_b_reservations',
  'CREATE TABLE serial_pilot_release_c_after_b_reservations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_grants(grant_digest),
  b_close_token TEXT UNIQUE REFERENCES serial_pilot_release_b_final_closes(close_token),
  b_close_digest TEXT UNIQUE REFERENCES serial_pilot_release_b_final_closes(close_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  c_job_id TEXT NOT NULL UNIQUE,
  c_expense_id TEXT NOT NULL UNIQUE CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_claim_token TEXT NOT NULL UNIQUE CHECK(length(c_claim_token)=36),
  c_epoch_id TEXT NOT NULL UNIQUE CHECK(c_epoch_id=''normal_scoped348_c_''||round_id),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  provider_digest TEXT NOT NULL CHECK(length(provider_digest)=64 AND provider_digest NOT GLOB ''*[^a-f0-9]*''),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  reserved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',reserved_at) IS reserved_at),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND b_close_token IS NOT NULL AND b_close_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND b_close_token IS NULL AND b_close_digest IS NULL))
) STRICT'),
 ('view','serial_pilot_release_c_after_b_scope','serial_pilot_release_c_after_b_scope',
  'CREATE VIEW serial_pilot_release_c_after_b_scope AS
SELECT b.*,c.job_id AS c_job_id,c.entity_key AS c_expense_id,c.trace_id AS c_trace_id,c.updated_at AS c_updated_at
FROM serial_pilot_release_b_final_close_lineage b
JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state=''OPEN'' AND r.selected_count>=2
JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=b.spreadsheet_id
  AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=b.source_revision
JOIN stable_sync_cutover cutover ON cutover.singleton=1 AND cutover.state=''ACTIVE''
JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=0 AND i.job_id=b.job_id
JOIN serial_pilot_round_items next ON next.round_id=r.round_id AND next.ordinal=i.ordinal+1
JOIN sync_jobs c ON c.job_id=next.job_id AND c.entity_type=''EXPENSE'' AND c.entity_version=1
  AND c.job_id<>b.job_id AND c.entity_key<>b.expense_id AND c.status=''PENDING'' AND c.attempt_count=0
  AND c.lease_token IS NULL AND c.lease_until IS NULL AND c.last_error IS NULL
  AND (c.next_attempt_at IS NULL OR c.next_attempt_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
JOIN expense_events expense ON expense.expense_id=c.entity_key AND expense.version=1 AND expense.status=''CONFIRMED''
  AND date(expense.transaction_date,''+0 days'')=expense.transaction_date AND substr(expense.transaction_date,1,7)=b.posting_month
JOIN expense_events previous ON previous.expense_id=b.expense_id AND previous.version=b.source_version AND previous.status=''CONFIRMED''
  AND date(previous.transaction_date,''+0 days'')=previous.transaction_date AND substr(previous.transaction_date,1,7)=b.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=b.spreadsheet_id AND post.expense_id=c.entity_key
JOIN continuous_daily_post_cutover_expenses prior ON prior.spreadsheet_id=b.spreadsheet_id AND prior.expense_id=b.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=b.notice_sheet_id AND cut.legacy_sheet_name=b.notice_sheet_name
  AND cut.continuous_sheet_id=b.daily_sheet_id AND cut.continuous_sheet_name=b.daily_sheet_name
  AND cut.raw_sheet_id=b.raw_sheet_id AND cut.raw_sheet_name=b.raw_sheet_name
  AND cut.detail_sheet_id=b.detail_sheet_id AND cut.detail_sheet_name=b.detail_sheet_name
WHERE b.source_version=1 AND b.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND (SELECT count(*) FROM serial_pilot_round_items member WHERE member.round_id=r.round_id)=r.selected_count
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=b.round_id OR q.c_job_id=c.job_id OR q.c_expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q WHERE q.round_id=b.round_id OR q.c_job_id=c.job_id OR q.c_expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims q WHERE q.spreadsheet_id=b.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.spreadsheet_id=b.spreadsheet_id
    AND (e.state IN (''ARMED'',''REVIEW'') OR (e.target_type=''EXPENSE'' AND e.target_key=c.entity_key AND e.target_version=1)))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id
    WHERE e.spreadsheet_id=b.spreadsheet_id AND o.state=''ADMITTED'')
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key IN (b.expense_id,c.entity_key) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN
    (''EXPENSE:''||b.expense_id||'':1'',''EXPENSE:''||b.expense_id||'':2'',''EXPENSE:''||c.entity_key||'':1'',''EXPENSE:''||c.entity_key||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id IN (c.entity_key,b.expense_id)
     OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'' OR substr(w.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|''))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w
    WHERE w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w
    WHERE w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i
    WHERE i.entity_key=c.entity_key OR substr(i.entity_key,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN (c.entity_key,b.expense_id)
    OR (w.spreadsheet_id=b.spreadsheet_id AND w.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=b.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_after_b_authority','serial_pilot_release_c_after_b_authority',
  'CREATE VIEW serial_pilot_release_c_after_b_authority AS
SELECT p.*,g.grant_digest AS successor_grant_digest,g.worker_version AS successor_worker,g.reader_digest AS successor_reader,
  g.external_fence_digest AS successor_fence,g.c_source_digest
FROM serial_pilot_release_c_after_b_scope p
JOIN serial_pilot_release_c_after_b_grants g ON g.round_id=p.round_id AND g.b_close_token=p.close_token AND g.b_close_digest=p.close_digest
  AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id AND g.c_trace_id=p.c_trace_id AND g.c_updated_at=p.c_updated_at
  AND g.c_source_revision=p.source_revision AND p.closed_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants other
    WHERE (other.round_id=g.round_id OR other.c_job_id=g.c_job_id) AND other.grant_digest<>g.grant_digest
      AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_after_b_lineage','serial_pilot_release_c_after_b_lineage',
  'CREATE VIEW serial_pilot_release_c_after_b_lineage AS
SELECT p.*,r.c_job_id,r.c_expense_id,r.c_claim_token,r.c_epoch_id,r.c_source_digest,r.c_source_revision,r.receipt_digest,r.reserved_at,
  g.c_trace_id,g.c_updated_at,g.grant_digest AS successor_grant_digest,g.worker_version AS successor_worker,
  g.reader_digest AS successor_reader,g.external_fence_digest AS successor_fence
FROM serial_pilot_release_b_final_close_lineage p
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=p.round_id AND r.b_close_token=p.close_token AND r.b_close_digest=p.close_digest
  AND r.c_source_revision=p.source_revision AND r.provider_digest=p.provider_digest
JOIN serial_pilot_release_c_after_b_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
  AND g.b_close_token=r.b_close_token AND g.b_close_digest=r.b_close_digest AND g.c_job_id=r.c_job_id AND g.c_expense_id=r.c_expense_id
  AND g.c_source_revision=r.c_source_revision AND g.c_source_digest=r.c_source_digest
  AND p.closed_at<=g.approved_at AND g.approved_at<=r.reserved_at AND r.reserved_at<g.expires_at
  AND (g.revoked_at IS NULL OR r.reserved_at<=g.revoked_at)
JOIN serial_pilot_round_items member ON member.round_id=r.round_id AND member.ordinal=1 AND member.job_id=r.c_job_id
JOIN stable_recovery_epochs e ON e.epoch_id=r.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=r.c_expense_id AND e.target_version=1 AND e.created_at=r.reserved_at
JOIN continuous_normal_recovery_admissions a ON a.epoch_id=e.epoch_id AND a.spreadsheet_id=e.spreadsheet_id
  AND a.expense_id=e.target_key AND a.source_version=e.target_version AND a.created_at=r.reserved_at'),
 ('trigger','serial_pilot_release_c_after_b_grant_guard','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR ((g.round_id=NEW.round_id OR g.c_job_id=NEW.c_job_id) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.c_trace_id=NEW.c_trace_id AND p.c_updated_at=NEW.c_updated_at AND p.source_revision=NEW.c_source_revision AND p.closed_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C completed-B grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_update','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.b_close_token<>NEW.b_close_token OR OLD.b_close_digest<>NEW.b_close_digest OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.c_expense_id<>NEW.c_expense_id OR OLD.c_trace_id<>NEW.c_trace_id OR OLD.c_updated_at<>NEW.c_updated_at
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C completed-B grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_no_delete','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_grants
BEGIN SELECT RAISE(ABORT,''release C completed-B grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_guard','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_reservations
WHEN NEW.reserved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id OR r.grant_digest=NEW.grant_digest
   OR r.b_close_token=NEW.b_close_token OR r.b_close_digest=NEW.b_close_digest OR r.c_job_id=NEW.c_job_id OR r.c_expense_id=NEW.c_expense_id
   OR r.c_claim_token=NEW.c_claim_token OR r.c_epoch_id=NEW.c_epoch_id OR r.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=NEW.c_epoch_id)
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=NEW.c_claim_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_authority p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.successor_grant_digest=NEW.grant_digest AND p.source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.provider_digest=NEW.provider_digest AND NEW.c_claim_token NOT IN (p.operation_token,p.admission_token,p.lease_token,p.close_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs p JOIN serial_pilot_release_b_final_closes c ON c.operation_token=p.operation_token
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE c.round_id=NEW.round_id AND c.close_token=NEW.b_close_token AND c.close_digest=NEW.b_close_digest)
BEGIN SELECT RAISE(ABORT,''release C completed-B reservation unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_apply','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_apply
AFTER INSERT ON serial_pilot_release_c_after_b_reservations
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
    THEN RAISE(ABORT,''release C completed-B schema unverified'') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    SELECT spreadsheet_id,NEW.c_claim_token,''HELD'',''SERIAL_PILOT_ADOPTED'',NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B claim unapplied'') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,''ARMED'',''EXPENSE'',NEW.c_expense_id,1,NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B epoch unapplied'') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,NEW.c_expense_id,1,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B admission unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_after_b_no_update','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_reservations
BEGIN SELECT RAISE(ABORT,''release C completed-B receipt immutable''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_delete','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_reservations
BEGIN SELECT RAISE(ABORT,''release C completed-B receipt retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_insert','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_insert
BEFORE INSERT ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id=NEW.job_id OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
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
 ('trigger','serial_pilot_release_c_after_b_job_delete','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_delete
BEFORE DELETE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations WHERE c_job_id=OLD.job_id)
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.operation_token=p.c_claim_token OR NEW.spreadsheet_id=b.spreadsheet_id)
    AND NOT (NEW.operation_token=p.c_claim_token AND NEW.spreadsheet_id=b.spreadsheet_id
      AND NEW.state=''HELD'' AND NEW.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.notice_stamp IS NULL
      AND NEW.notice_identity IS NULL AND NEW.review_reason IS NULL
      AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=b.spreadsheet_id)))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
   WHERE c.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_pause_results result ON result.c_claim_token=a.c_claim_token AND result.observation_digest=a.pause_digest
     JOIN serial_pilot_release_c_pause_attempts original ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE a.c_claim_token=OLD.operation_token AND OLD.created_at=p.reserved_at AND OLD.updated_at=p.reserved_at
       AND NEW.updated_at=a.adopted_at AND NEW.notice_stamp=original.pause_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE a.spreadsheet_id=OLD.spreadsheet_id AND a.c_claim_token=OLD.operation_token AND a.operation_token=NEW.operation_token
       AND a.reserved_at=OLD.created_at AND a.adopted_at=OLD.updated_at AND a.admitted_at=NEW.updated_at
       AND a.pause_stamp=OLD.notice_stamp AND a.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations WHERE c_claim_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_epoch_insert','stable_recovery_epochs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_epoch_insert
BEFORE INSERT ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.epoch_id=p.c_epoch_id OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state IN (''ARMED'',''REVIEW'')))
    AND NOT (NEW.epoch_id=p.c_epoch_id AND NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state=''ARMED''
      AND NEW.target_type=''EXPENSE'' AND NEW.target_key=p.c_expense_id AND NEW.target_version=1
      AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.rowid=NEW.rowid OR e.epoch_id=p.c_epoch_id)))
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e JOIN serial_pilot_release_c_after_b_reservations p ON p.c_epoch_id=e.epoch_id
   WHERE e.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C epoch fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_epoch_update','stable_recovery_epochs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN (''ARMED'',''REVIEW'') AND NEW.state IN (''ARMED'',''REVIEW'')))
BEGIN SELECT RAISE(ABORT,''release C epoch fenced''); END'),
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
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider marker fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_cancel','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_cancel
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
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
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.claim_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_handoff','continuous_normal_notice_handoffs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_handoff
BEFORE INSERT ON continuous_normal_notice_handoffs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_final_notice','continuous_final_notice_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_final_notice
BEFORE INSERT ON continuous_final_notice_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('view','serial_pilot_release_b_protected_failures','serial_pilot_release_b_protected_failures',
  'CREATE VIEW serial_pilot_release_b_protected_failures AS
SELECT ''malipang-jobs'' AS queue_name, ''EXPENSE:''||b.expense_id||'':''||b.source_version AS job_key
FROM serial_pilot_release_b_reservations b
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=b.round_id AND r.state=''CLOSED'')
UNION ALL
SELECT ''malipang-jobs'',''EXPENSE:''||c.c_expense_id||'':1'' FROM serial_pilot_release_c_park_reservations c
UNION ALL
SELECT ''malipang-jobs'',''EXPENSE:''||c.c_expense_id||'':1'' FROM serial_pilot_release_c_after_b_reservations c'),
 ('trigger','serial_pilot_release_b_raw_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_raw_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
  WHERE b.spreadsheet_id=NEW.spreadsheet_id OR a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=NEW.spreadsheet_id
  JOIN serial_pilot_release_b_final_closes terminal ON terminal.round_id=p.round_id AND terminal.close_token=p.b_close_token
    AND terminal.close_digest=p.b_close_digest
  WHERE p.c_claim_token=NEW.operation_token AND NEW.state=''HELD'' AND NEW.phase=''SERIAL_PILOT_ADOPTED''
    AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL AND NEW.review_reason IS NULL
    AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c
      WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id OR c.operation_token=NEW.operation_token))
BEGIN SELECT RAISE(ABORT,''release B RAW claim fenced''); END'))
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

INSERT INTO serial_pilot_release_c_detail_ledger_catalogue(revision,kind,name,subject,ddl) VALUES
 (110,'table','serial_pilot_release_c_detail_ledger_grants','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_pause_results(pause_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 (110,'table','serial_pilot_release_c_detail_ledger_preparations','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_preparations (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id>=0),
  detail_sheet_name TEXT NOT NULL CHECK(length(detail_sheet_name)>0),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  entity_id TEXT GENERATED ALWAYS AS(c_expense_id||''|''||item_id) STORED,
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB ''*[^a-f0-9]*''),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker=''LWC_''||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode=''REPLACE'' AND target_row<=before_rows
      AND substr(reservation_marker,1,length(''MPL1_EMPTY_''||target_row||''_''))=''MPL1_EMPTY_''||target_row||''_''
      AND length(reservation_marker)=length(''MPL1_EMPTY_''||target_row||''_'')+32
      AND substr(reservation_marker,-32) NOT GLOB ''*[^a-f0-9]*'')
    OR (write_mode=''APPEND'' AND target_row=before_rows+1 AND reservation_marker=''MPL1_APPEND_''||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,''$.requests'') IS ''array''
    AND json_array_length(request_body,''$.requests'')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 (110,'table','serial_pilot_release_c_detail_ledger_spends','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_ledger_preparations(operation_token),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 (110,'view','serial_pilot_release_c_detail_ledger_prepared_rows','serial_pilot_release_c_detail_ledger_prepared_rows',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_prepared_rows AS
SELECT d.*,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,e.rowid AS ledger_evidence_rowid,
  j.state AS ledger_state,j.updated_at AS ledger_journal_updated_at
FROM serial_pilot_release_c_detail_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
  AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
  AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token
  AND ((j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at) OR (j.state=''VERIFIED'' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.entity_id
  AND e.projection=''DETAIL'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.detail_sheet_id AND e.sheet_name=d.detail_sheet_name
  AND e.source_version=1 AND e.operation_token=d.operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 (110,'view','serial_pilot_release_c_detail_ledger_lineage','serial_pilot_release_c_detail_ledger_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_lineage AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,t.pause_stamp AS detail_pause_stamp
FROM serial_pilot_release_c_detail_pause_lineage p
JOIN serial_pilot_release_c_detail_pause_results r ON r.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_pause_attempts t ON t.operation_token=p.operation_token AND t.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
  AND observer.round_id=p.round_id AND observer.receipt_digest=p.receipt_digest AND observer.plan_digest=p.plan_digest
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.stage_index=p.stage_index
  AND observer.item_id=p.first_item_id AND observer.mode=''OBSERVE'' AND observer.observer_attempt_token=t.attempt_token
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 (110,'view','serial_pilot_release_c_detail_ledger_retained','serial_pilot_release_c_detail_ledger_retained',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_retained AS
SELECT p.*,d.entity_id AS ledger_entity_id,d.grant_digest AS ledger_grant_digest,g.external_fence_digest AS ledger_fence,
  g.expires_at AS ledger_grant_expires_at,g.revoked_at AS ledger_grant_revoked_at,
  d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,d.reservation_marker AS ledger_reservation_marker,
  d.marker AS ledger_marker,d.target_row AS ledger_target_row,d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,d.ledger_state,d.ledger_journal_updated_at,
  d.ledger_marker_rowid,d.ledger_journal_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)'),
 (110,'view','serial_pilot_release_c_detail_ledger_spent','serial_pilot_release_c_detail_ledger_spent',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_detail_ledger_retained p
JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=p.operation_token AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND p.ledger_prepared_at<=s.started_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at)'),
 (110,'view','serial_pilot_release_c_detail_ledger_scope','serial_pilot_release_c_detail_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_scope AS
SELECT p.*,d.prepare_token AS ledger_prepare_token,d.grant_digest AS prepared_grant_digest
FROM serial_pilot_release_c_detail_ledger_lineage p
LEFT JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id AND d.ledger_state=''IN_FLIGHT''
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
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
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
    AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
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
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations x
    WHERE x.operation_token=p.operation_token))'),
 (110,'view','serial_pilot_release_c_detail_ledger_authority','serial_pilot_release_c_detail_ledger_authority',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_authority AS
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_c_detail_ledger_scope p
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest AND g.operation_token=p.operation_token
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (p.prepared_grant_digest IS NULL OR p.prepared_grant_digest=g.grant_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_grant_guard','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
   AND p.detail_pause_digest=NEW.pause_digest AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
   AND p.first_item_id=NEW.item_id AND p.detail_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until
   AND p.ledger_prepare_token IS NULL)
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant unverified''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_grant_update','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_grant_no_delete','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_prepare_guard','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index OR d.grant_digest=NEW.grant_digest
   OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest,ledger_prepare_token,spreadsheet_id,c_expense_id,c_source_digest,
       lease_token,stage_index,first_item_id,detail_sheet_id,detail_sheet_name
     FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p CROSS JOIN (SELECT CASE WHEN NEW.write_mode=''REPLACE'' THEN json_extract(NEW.request_body,''$.requests[0].findReplace.replacement'')
     ELSE json_extract(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'') END AS payload) body
   WHERE (p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.ledger_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.lease_token=p.lease_token AND NEW.stage_index=p.stage_index AND NEW.item_id=p.first_item_id
     AND NEW.detail_sheet_id=p.detail_sheet_id AND NEW.detail_sheet_name=p.detail_sheet_name)
     AND (typeof(body.payload)=''text'' AND substr(body.payload,-37)=''␟''||NEW.marker
       AND substr(body.payload,1,length(''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.first_item_id||''␟1␟CONFIRMED␟␟␟s:''||p.first_item_id||''␟s:''||p.c_expense_id||''␟''))
         =''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.first_item_id||''␟1␟CONFIRMED␟␟␟s:''||p.first_item_id||''␟s:''||p.c_expense_id||''␟'')
     AND ((NEW.write_mode=''REPLACE'' AND NEW.request_body=json_object(''requests'',json_array(
       json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.detail_sheet_id,''startRowIndex'',NEW.target_row-1,
         ''endRowIndex'',NEW.target_row,''startColumnIndex'',25,''endColumnIndex'',26),''find'',NEW.reservation_marker,''replacement'',body.payload,
         ''matchCase'',json(''true''),''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
       OR (NEW.write_mode=''APPEND'' AND NEW.request_body=json_set(''{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6)=\"CANCELLED\",INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,8),IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),3,9999),\"\")),\"\"),\"\")"}},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}'',
         ''$.requests[0].appendCells.sheetId'',p.detail_sheet_id,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'',body.payload))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger preparation unverified''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_prepare_apply','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_detail_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.detail_sheet_id,NEW.reservation_marker,NEW.entity_id,1,NEW.operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,''EXPENSE'',NEW.entity_id,''DETAIL'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,
      NEW.c_source_digest,NEW.operation_token,''IN_FLIGHT'',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL journal unapplied'') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.entity_id,''DETAIL'',''CONFIRM'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,NEW.operation_token,
      NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL evidence unapplied'') END;
END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_spend_guard','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT operation_token,ledger_grant_digest FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_ledger_prepared_rows d
     ON d.operation_token=p.operation_token AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.ledger_state=''IN_FLIGHT''
     AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger spend unverified''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_prepare_no_update','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_prepare_no_delete','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_spend_no_update','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_spend_no_delete','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_marker_insert_fence','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_marker_insert_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations origin
   WHERE substr(NEW.entity_id,1,length(origin.c_expense_id)+1)=origin.c_expense_id||''|'')
 )
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger marker fenced''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_projection_insert_fence','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_projection_insert_fence
BEFORE INSERT ON stable_projection_writes
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger projection fenced''); END'),
 (110,'trigger','serial_pilot_release_c_detail_ledger_evidence_insert_fence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_evidence_insert_fence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger evidence fenced''); END'),
 (110,'trigger','serial_pilot_release_c_after_b_no_projection','stable_projection_writes',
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 (110,'trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END');

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_ledger_integrity AS
SELECT verified FROM serial_pilot_release_c_detail_pause_integrity
WHERE (SELECT COUNT(*) FROM serial_pilot_release_c_detail_ledger_catalogue WHERE revision=110)=24
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_catalogue e WHERE e.revision=110 AND NOT EXISTS(
    SELECT 1 FROM sqlite_schema actual
    WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));
