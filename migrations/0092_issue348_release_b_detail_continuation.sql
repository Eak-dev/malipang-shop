-- An observed Ready cursor grants only the next immutable DETAIL item.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_continuation_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  prior_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_ready_results(operation_token),
  prior_ready_digest TEXT NOT NULL CHECK(length(prior_ready_digest)=64 AND prior_ready_digest NOT GLOB '*[^a-f0-9]*'),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_continuations (
  operation_token TEXT PRIMARY KEY CHECK(length(operation_token)=36),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_continuation_grants(grant_digest),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36 AND admission_token<>operation_token),
  prior_operation_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_results(operation_token),
  prior_ready_digest TEXT NOT NULL CHECK(length(prior_ready_digest)=64 AND prior_ready_digest NOT GLOB '*[^a-f0-9]*'),
  prior_proof_digest TEXT NOT NULL CHECK(length(prior_proof_digest)=64 AND prior_proof_digest NOT GLOB '*[^a-f0-9]*'),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prior_admitted_at) IS prior_admitted_at),
  prior_lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prior_admitted_at,'+15 minutes') IS prior_lease_until),
  prior_pacing_limit INTEGER NOT NULL CHECK(prior_pacing_limit BETWEEN 52 AND 60),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token NOT IN (operation_token,admission_token,prior_operation_token,prior_lease_token)),
  pacing_limit INTEGER NOT NULL CHECK(pacing_limit BETWEEN 52 AND 60),
  admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at) IS admitted_at),
  lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at,'+15 minutes') IS lease_until),
  CHECK(operation_token NOT IN (prior_operation_token,prior_lease_token)),
  UNIQUE(round_id,stage_index)
) STRICT;

-- A completed handoff depends on base receipts and the original plan. It cannot
-- read the Ready cursor view, whose provider lineage includes these successors.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_lineage AS
WITH first_plan AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_admission_intents WHERE next_stage='DETAIL')
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.job_id,b.expense_id,b.trace_id,b.source_version,b.source_revision,
  b.source_digest,b.posting_month,b.owner_grant_digest,b.notice_sheet_id,b.notice_sheet_name,b.daily_sheet_id,b.daily_sheet_name,
  b.raw_sheet_id,b.raw_sheet_name,b.detail_sheet_id,b.detail_sheet_name,b.notice_style_digest,b.origin_notice_identity,b.epoch_id,
  b.plan_json,b.plan_digest,b.item_count,n.stage_index,n.item_id,n.prior_ready_digest AS predecessor_ready_digest,
  b.detail_ready_digest AS plan_ready_digest,a.ready_status,a.ready_stamp,n.operation_token,n.lease_token,n.lease_until,
  n.pacing_limit,n.admitted_at,b.ledger_before_rows+(b.ledger_write_mode='APPEND') AS raw_rows
FROM first_plan b
JOIN serial_pilot_release_b_detail_continuations n ON n.round_id=b.round_id AND n.plan_digest=b.plan_digest
  AND n.stage_index BETWEEN 2 AND b.item_count AND n.item_id=json_extract(b.plan_json,'$['||(n.stage_index-1)||']')
JOIN serial_pilot_release_b_detail_continuation_grants g ON g.grant_digest=n.grant_digest AND g.round_id=n.round_id
  AND g.owner_grant_digest=b.owner_grant_digest AND g.prior_operation_token=n.prior_operation_token AND g.prior_ready_digest=n.prior_ready_digest
  AND g.plan_digest=n.plan_digest AND g.stage_index=n.stage_index AND g.item_id=n.item_id
  AND g.approved_at<=n.admitted_at AND n.admitted_at<g.expires_at AND (g.revoked_at IS NULL OR n.admitted_at<=g.revoked_at)
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=n.prior_operation_token AND r.round_id=n.round_id
  AND r.stage_index=n.stage_index-1 AND r.next_stage='DETAIL' AND r.next_stage_index=n.stage_index AND r.next_item_id=n.item_id
  AND r.item_id=json_extract(b.plan_json,'$['||(n.stage_index-2)||']') AND r.observation_digest=n.prior_ready_digest
  AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_b_detail_ready_attempts a ON a.operation_token=r.operation_token AND a.round_id=n.round_id
  AND a.stage_index=r.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=r.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at AND s.started_at<=r.verified_at
JOIN serial_pilot_release_b_detail_proofs prior_proof ON prior_proof.operation_token=r.operation_token AND prior_proof.round_id=n.round_id
  AND prior_proof.stage_index=r.stage_index AND prior_proof.item_id=r.item_id AND prior_proof.proof_digest=n.prior_proof_digest
JOIN stable_recovery_operations prior ON prior.operation_token=n.prior_operation_token AND prior.epoch_id=b.epoch_id
  AND prior.state='VERIFIED' AND prior.admitted_at=n.prior_admitted_at AND prior.verified_at=n.admitted_at
JOIN stable_recovery_operations current ON current.operation_token=n.operation_token AND current.epoch_id=b.epoch_id
  AND current.admitted_at=n.admitted_at
  AND ((current.state='ADMITTED' AND current.verified_at IS NULL)
    OR (current.state='VERIFIED' AND current.verified_at>=n.admitted_at));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_scope AS
WITH ready AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_cursors WHERE next_stage='DETAIL')
SELECT p.*
FROM ready p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.fingerprint=p.incident_fingerprint
  AND scope.spreadsheet_id=p.spreadsheet_id AND scope.source_revision=p.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=p.source_revision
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
  AND p.next_stage_index=p.stage_index+1 AND p.next_stage_index<=p.item_count
  AND p.next_item_id=json_extract(p.plan_json,'$['||p.stage_index||']')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.prior_operation_token=p.operation_token
    OR (n.round_id=p.round_id AND n.stage_index=p.next_stage_index))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE'
    AND w.projection='DETAIL' AND w.entity_id=p.expense_id||'|'||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.spreadsheet_id=p.spreadsheet_id
    AND w.projection='DETAIL' AND w.entity_id=p.expense_id||'|'||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.spreadsheet_id=p.spreadsheet_id
    AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.expense_id||'|'||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.expense_id||'|'||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_authority AS
SELECT p.*,g.grant_digest AS continuation_grant_digest,g.worker_version AS continuation_worker,g.reader_digest AS continuation_reader,
  g.external_fence_digest AS continuation_fence
FROM serial_pilot_release_b_detail_continuation_scope p
JOIN serial_pilot_release_b_detail_continuation_grants g ON g.prior_operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.prior_ready_digest=p.observation_digest AND g.plan_digest=p.plan_digest
  AND g.stage_index=p.next_stage_index AND g.item_id=p.next_item_id AND p.verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_grants other
    WHERE (other.prior_operation_token=g.prior_operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- The BEFORE guard checks provider lineage. The AFTER program uses this
-- immutable materialization while it moves the four live witnesses.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_intents AS
SELECT n.*,b.spreadsheet_id,b.expense_id,b.trace_id,b.job_id,b.epoch_id,b.source_version
FROM serial_pilot_release_b_detail_continuations n
JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_continuation_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.prior_operation_token=NEW.prior_operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_scope p
   WHERE p.operation_token=NEW.prior_operation_token AND p.round_id=NEW.round_id AND p.owner_grant_digest=NEW.owner_grant_digest
     AND p.observation_digest=NEW.prior_ready_digest AND p.plan_digest=NEW.plan_digest AND p.verified_at<=NEW.approved_at
     AND p.next_stage_index=NEW.stage_index AND p.next_item_id=NEW.item_id)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_continuation_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.prior_operation_token<>NEW.prior_operation_token OR OLD.prior_ready_digest<>NEW.prior_ready_digest OR OLD.plan_digest<>NEW.plan_digest
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.owner_grant_digest<>NEW.owner_grant_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_continuation_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_guard
BEFORE INSERT ON serial_pilot_release_b_detail_continuations
WHEN NEW.admitted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.rowid=NEW.rowid OR n.grant_digest=NEW.grant_digest
   OR n.prior_operation_token=NEW.prior_operation_token OR (n.round_id=NEW.round_id AND n.stage_index=NEW.stage_index)
   OR n.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
   WHERE a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_authority p
   WHERE p.operation_token=NEW.prior_operation_token AND p.round_id=NEW.round_id AND p.continuation_grant_digest=NEW.grant_digest
     AND p.observation_digest=NEW.prior_ready_digest AND p.detail_proof_digest=NEW.prior_proof_digest AND p.plan_digest=NEW.plan_digest
     AND p.next_stage_index=NEW.stage_index AND p.next_item_id=NEW.item_id AND p.lease_token=NEW.prior_lease_token
     AND p.lease_until=NEW.prior_lease_until AND p.admitted_at=NEW.prior_admitted_at AND p.pacing_limit=NEW.prior_pacing_limit
     AND unixepoch(NEW.admitted_at,'subsec')-unixepoch(p.admitted_at,'subsec')>=75)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_apply
AFTER INSERT ON serial_pilot_release_b_detail_continuations
BEGIN
 UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
   reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
   last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER),total_admissions=total_admissions+1
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.spreadsheet_id=stable_sheet_pacing.spreadsheet_id)
   AND last_admission_ms=CAST(round(unixepoch(NEW.prior_admitted_at,'subsec')*1000) AS INTEGER)
   AND window_minute=CAST(unixepoch(NEW.prior_admitted_at)/60 AS INTEGER) AND reserved_units BETWEEN 52 AND NEW.prior_pacing_limit
   AND CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER)-last_admission_ms>=75000
   AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL continuation pacing unapplied') END;
 UPDATE sync_jobs SET attempt_count=NEW.stage_index+2,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.job_id=sync_jobs.job_id AND i.expense_id=sync_jobs.entity_key
     AND i.source_version=sync_jobs.entity_version AND i.trace_id=sync_jobs.trace_id)
   AND entity_type='EXPENSE' AND status='PROCESSING' AND attempt_count=NEW.stage_index+1
   AND last_error IS NULL AND next_attempt_at IS NULL AND lease_token=NEW.prior_lease_token
   AND lease_until=NEW.prior_lease_until AND updated_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL continuation job unapplied') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id)
   AND operation_token=NEW.prior_operation_token AND updated_at=NEW.prior_admitted_at AND state='HELD'
   AND phase='SERIAL_PILOT_ADOPTED' AND review_reason IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL continuation claim unapplied') END;
 UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.epoch_id=stable_recovery_operations.epoch_id)
   AND operation_token=NEW.prior_operation_token AND state='ADMITTED' AND verified_at IS NULL AND admitted_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL continuation predecessor unapplied') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT operation_token,epoch_id,'ADMITTED',admitted_at FROM serial_pilot_release_b_detail_continuation_intents
   WHERE operation_token=NEW.operation_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL continuation operation unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_continuations
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_continuations
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=n.operation_token))
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation publication fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection='DETAIL' AND NEW.state='IN_FLIGHT' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.source_version=1 AND NEW.sheet_id=p.detail_sheet_id
    AND NEW.operation_token=p.operation_token AND NEW.marker=p.ledger_reservation_marker AND NEW.created_at=p.ledger_prepared_at)
 OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
  JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=m.operation_token AND d.reservation_marker=m.marker
  WHERE m.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation marker fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection='DETAIL' AND NEW.operation_kind='CONFIRM' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL continuation evidence fenced'); END;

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
BEGIN
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_claim_update;
CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=b.round_id AND n.operation_token=c.operation_token)
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND NEW.created_at=OLD.created_at AND NEW.review_reason IS OLD.review_reason
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
       AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
        AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions adopted ON adopted.round_id=b.round_id AND adopted.adopted_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.updated_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
       AND OLD.notice_stamp=b.origin_notice_stamp AND OLD.notice_identity=b.origin_notice_identity
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status='PROCESSING' AND j.attempt_count=3 AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     AND j.updated_at=i.detail_admitted_at WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.next_stage='DETAIL'
     AND i.raw_operation_token=OLD.operation_token AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status='PROCESSING' AND j.attempt_count=i.stage_index+2 AND j.lease_token=i.lease_token
     AND j.lease_until=i.lease_until AND j.updated_at=i.admitted_at
     WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.prior_operation_token=OLD.operation_token AND i.prior_admitted_at=OLD.updated_at
       AND i.operation_token=NEW.operation_token AND i.admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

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
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_provider_fence;
CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.round_id=b.round_id AND n.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.admitted_at
   JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
     AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   WHERE b.epoch_id=NEW.epoch_id AND b.claim_token=NEW.operation_token))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
       AND c.review_reason IS NULL AND c.updated_at=a.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.epoch_id=NEW.epoch_id))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.raw_operation_token AND prior.admitted_at=i.raw_admitted_at
     AND prior.state='VERIFIED' AND prior.verified_at=i.detail_admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.updated_at=i.detail_admitted_at
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     WHERE i.next_stage='DETAIL' AND i.epoch_id=NEW.epoch_id
       AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.prior_operation_token AND prior.admitted_at=i.prior_admitted_at
     AND prior.state='VERIFIED' AND prior.verified_at=i.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=i.stage_index+2 AND j.updated_at=i.admitted_at
       AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until
     WHERE i.epoch_id=NEW.epoch_id AND i.operation_token=NEW.operation_token AND i.admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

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

DROP VIEW IF EXISTS serial_pilot_release_b_detail_pause_lineage;
CREATE VIEW serial_pilot_release_b_detail_pause_lineage AS
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.first_item_id AS item_id,d.detail_ready_digest AS predecessor_ready_digest,
  d.detail_ready_digest AS plan_ready_digest,
  d.detail_ready_status AS ready_status,d.detail_ready_stamp AS ready_stamp,d.detail_operation_token AS operation_token,
  d.detail_lease_token AS lease_token,d.detail_lease_until AS lease_until,d.detail_pacing_limit AS pacing_limit,d.detail_admitted_at AS admitted_at,
  d.ledger_before_rows+(d.ledger_write_mode='APPEND') AS raw_rows
FROM serial_pilot_release_b_detail_admission_intents d
WHERE d.next_stage='DETAIL' AND d.stage_index BETWEEN 1 AND 500 AND d.stage_index<=d.item_count
  AND d.first_item_id=json_extract(d.plan_json,'$['||(d.stage_index-1)||']')
UNION ALL
SELECT * FROM serial_pilot_release_b_detail_continuation_lineage;

DROP VIEW IF EXISTS serial_pilot_release_b_detail_pause_integrity;
CREATE VIEW serial_pilot_release_b_detail_pause_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_detail_pause_lineage','serial_pilot_release_b_detail_pause_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_pause_lineage AS
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.first_item_id AS item_id,d.detail_ready_digest AS predecessor_ready_digest,
  d.detail_ready_digest AS plan_ready_digest,
  d.detail_ready_status AS ready_status,d.detail_ready_stamp AS ready_stamp,d.detail_operation_token AS operation_token,
  d.detail_lease_token AS lease_token,d.detail_lease_until AS lease_until,d.detail_pacing_limit AS pacing_limit,d.detail_admitted_at AS admitted_at,
  d.ledger_before_rows+(d.ledger_write_mode=''APPEND'') AS raw_rows
FROM serial_pilot_release_b_detail_admission_intents d
WHERE d.next_stage=''DETAIL'' AND d.stage_index BETWEEN 1 AND 500 AND d.stage_index<=d.item_count
  AND d.first_item_id=json_extract(d.plan_json,''$[''||(d.stage_index-1)||'']'')
UNION ALL
SELECT * FROM serial_pilot_release_b_detail_continuation_lineage'),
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
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_catalogue)
 AND NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));

DROP VIEW IF EXISTS serial_pilot_release_b_detail_ready_verified_lineage;
CREATE VIEW serial_pilot_release_b_detail_ready_verified_lineage AS
WITH detail_spend AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.item_id,d.predecessor_ready_digest,d.plan_ready_digest,d.operation_token,d.lease_token,
  d.lease_until,d.pacing_limit,d.admitted_at,d.raw_rows,d.ledger_entity_id,d.pause_digest,d.pause_stamp,d.ledger_prepare_token,
  d.ledger_dispatch_token,d.ledger_request_digest,d.ledger_target_row,d.ledger_before_rows,d.ledger_write_mode,d.ledger_marker,
  d.ledger_reservation_marker,d.ledger_before_digest,d.ledger_payload_digest,d.grid_digest,d.request_body,
  p.proof_digest AS detail_proof_digest,p.preimage_digest AS detail_preimage_digest,
  p.verified_at AS detail_proof_verified_at,p.grant_digest AS detail_proof_grant_digest,g.external_fence_digest AS detail_proof_fence,
  CASE WHEN d.stage_index<d.item_count THEN 'DETAIL' ELSE 'FINAL' END AS next_stage,
  CASE WHEN d.stage_index<d.item_count THEN d.stage_index+1 END AS next_stage_index,
  CASE WHEN d.stage_index<d.item_count THEN json_extract(d.plan_json,'$['||d.stage_index||']') END AS next_item_id
FROM detail_spend d
JOIN serial_pilot_release_b_detail_proofs p ON p.operation_token=d.operation_token AND p.round_id=d.round_id
  AND p.stage_index=d.stage_index AND p.item_id=d.item_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=d.ledger_dispatch_token AND p.request_digest=d.ledger_request_digest AND d.ledger_state='VERIFIED'
  AND d.ledger_journal_updated_at=p.verified_at AND d.ledger_started_at<=p.verified_at
JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=p.grant_digest AND g.operation_token=d.operation_token
  AND g.round_id=d.round_id AND g.stage_index=d.stage_index AND g.lease_token=d.lease_token AND g.owner_grant_digest=d.owner_grant_digest
  AND g.plan_digest=d.plan_digest AND g.pause_digest=d.pause_digest AND g.prepare_token=p.prepare_token
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest AND d.ledger_started_at<=g.approved_at
  AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
  AND (d.writer_revoked_at<=g.approved_at OR d.writer_expires_at<=g.approved_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type='EXPENSE'
  AND i.entity_id=d.ledger_entity_id AND i.projection='DETAIL' AND i.sheet_id=d.detail_sheet_id AND i.sheet_name=d.detail_sheet_name
  AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
  AND i.preimage_digest=p.preimage_digest AND i.created_at=p.verified_at
WHERE d.item_count=json_array_length(d.plan_json) AND d.stage_index BETWEEN 1 AND d.item_count AND d.item_count<=500
  AND (d.stage_index=d.item_count OR (json_type(d.plan_json,'$['||d.stage_index||']')='text'
    AND length(json_extract(d.plan_json,'$['||d.stage_index||']')) BETWEEN 6 AND 133
    AND json_extract(d.plan_json,'$['||d.stage_index||']')<>d.item_id));

DROP VIEW IF EXISTS serial_pilot_release_b_detail_ready_integrity;
CREATE VIEW serial_pilot_release_b_detail_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_detail_ready_verified_lineage','serial_pilot_release_b_detail_ready_verified_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_ready_verified_lineage AS
WITH detail_spend AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.item_id,d.predecessor_ready_digest,d.plan_ready_digest,d.operation_token,d.lease_token,
  d.lease_until,d.pacing_limit,d.admitted_at,d.raw_rows,d.ledger_entity_id,d.pause_digest,d.pause_stamp,d.ledger_prepare_token,
  d.ledger_dispatch_token,d.ledger_request_digest,d.ledger_target_row,d.ledger_before_rows,d.ledger_write_mode,d.ledger_marker,
  d.ledger_reservation_marker,d.ledger_before_digest,d.ledger_payload_digest,d.grid_digest,d.request_body,
  p.proof_digest AS detail_proof_digest,p.preimage_digest AS detail_preimage_digest,
  p.verified_at AS detail_proof_verified_at,p.grant_digest AS detail_proof_grant_digest,g.external_fence_digest AS detail_proof_fence,
  CASE WHEN d.stage_index<d.item_count THEN ''DETAIL'' ELSE ''FINAL'' END AS next_stage,
  CASE WHEN d.stage_index<d.item_count THEN d.stage_index+1 END AS next_stage_index,
  CASE WHEN d.stage_index<d.item_count THEN json_extract(d.plan_json,''$[''||d.stage_index||'']'') END AS next_item_id
FROM detail_spend d
JOIN serial_pilot_release_b_detail_proofs p ON p.operation_token=d.operation_token AND p.round_id=d.round_id
  AND p.stage_index=d.stage_index AND p.item_id=d.item_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=d.ledger_dispatch_token AND p.request_digest=d.ledger_request_digest AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=p.verified_at AND d.ledger_started_at<=p.verified_at
JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=p.grant_digest AND g.operation_token=d.operation_token
  AND g.round_id=d.round_id AND g.stage_index=d.stage_index AND g.lease_token=d.lease_token AND g.owner_grant_digest=d.owner_grant_digest
  AND g.plan_digest=d.plan_digest AND g.pause_digest=d.pause_digest AND g.prepare_token=p.prepare_token
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest AND d.ledger_started_at<=g.approved_at
  AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
  AND (d.writer_revoked_at<=g.approved_at OR d.writer_expires_at<=g.approved_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=d.ledger_entity_id AND i.projection=''DETAIL'' AND i.sheet_id=d.detail_sheet_id AND i.sheet_name=d.detail_sheet_name
  AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
  AND i.preimage_digest=p.preimage_digest AND i.created_at=p.verified_at
WHERE d.item_count=json_array_length(d.plan_json) AND d.stage_index BETWEEN 1 AND d.item_count AND d.item_count<=500
  AND (d.stage_index=d.item_count OR (json_type(d.plan_json,''$[''||d.stage_index||'']'')=''text''
    AND length(json_extract(d.plan_json,''$[''||d.stage_index||'']'')) BETWEEN 6 AND 133
    AND json_extract(d.plan_json,''$[''||d.stage_index||'']'')<>d.item_id))'),
 ('view','serial_pilot_release_b_detail_ready_scope','serial_pilot_release_b_detail_ready_scope',
  'CREATE VIEW serial_pilot_release_b_detail_ready_scope AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT d.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
  THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM detail_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_scope p
  WHERE p.operation_token=d.operation_token AND p.lease_token=d.lease_token AND p.stage_index=d.stage_index
    AND p.plan_digest=d.plan_digest AND p.pause_digest=d.pause_digest AND p.ledger_prepare_token=d.ledger_prepare_token
    AND p.ledger_dispatch_token=d.ledger_dispatch_token AND p.ledger_request_digest=d.ledger_request_digest
    AND p.ledger_journal_updated_at=d.detail_proof_verified_at AND p.ledger_state=''VERIFIED'')'),
 ('view','serial_pilot_release_b_detail_ready_authority','serial_pilot_release_b_detail_ready_authority',
  'CREATE VIEW serial_pilot_release_b_detail_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_detail_ready_scope p
JOIN serial_pilot_release_b_detail_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest
  AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_detail_ready_spent','serial_pilot_release_b_detail_ready_spent',
  'CREATE VIEW serial_pilot_release_b_detail_ready_spent AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.operation_token,a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,s.dispatch_token,s.started_at,
  g.grant_digest AS origin_grant_digest,g.external_fence_digest AS origin_fence,g.revoked_at AS origin_revoked_at,g.expires_at AS origin_expires_at
FROM detail_lineage p
JOIN serial_pilot_release_b_detail_ready_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index
JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=p.operation_token
  AND g.mode=''DISPATCH'' AND g.round_id=p.round_id AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at AND g.approved_at<=a.prepared_at
  AND s.started_at<g.expires_at AND g.expires_at<=p.lease_until AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_b_detail_ready_cursors','serial_pilot_release_b_detail_ready_cursors',
  'CREATE VIEW serial_pilot_release_b_detail_ready_cursors AS
WITH lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.*,r.observation_digest,r.observation_grant_digest,r.verified_at,s.ready_status AS recorded_ready_status,
  s.ready_stamp AS recorded_ready_stamp,s.attempt_token,s.dispatch_token,s.request_digest AS ready_request_digest,
  s.origin_grant_digest,s.origin_fence,g.external_fence_digest AS observer_fence
FROM lineage p
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
  AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.next_stage=p.next_stage
  AND r.next_stage_index IS p.next_stage_index AND r.next_item_id IS p.next_item_id
JOIN serial_pilot_release_b_detail_ready_spent s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.round_id=p.round_id AND g.stage_index=p.stage_index
  AND g.lease_token=p.lease_token AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest
  AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest AND s.started_at<=g.approved_at
  AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_guard','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.lease_token=NEW.lease_token
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest
   AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spent s
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
      AND (s.origin_revoked_at<=NEW.approved_at OR s.origin_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_update','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.round_id<>NEW.round_id OR OLD.stage_index<>NEW.stage_index OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.owner_grant_digest<>NEW.owner_grant_digest
 OR OLD.proof_digest<>NEW.proof_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_no_delete','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_guard','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_guard','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.ready_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.ready_status=p.next_ready_status AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY spend unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_guard','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index)
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_spent s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token AND s.ready_status=p.next_ready_status
   JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=p.ready_grant_digest
     AND s.started_at<=g.approved_at AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
   WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id
   AND p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest
   AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
   AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY result unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_no_update','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_no_delete','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_no_update','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_no_delete','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_no_update','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_no_delete','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'))
SELECT verified FROM serial_pilot_release_b_detail_proof_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_detail_continuation_lineage','serial_pilot_release_b_detail_continuation_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_continuation_lineage AS
WITH first_plan AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_admission_intents WHERE next_stage=''DETAIL'')
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.job_id,b.expense_id,b.trace_id,b.source_version,b.source_revision,
  b.source_digest,b.posting_month,b.owner_grant_digest,b.notice_sheet_id,b.notice_sheet_name,b.daily_sheet_id,b.daily_sheet_name,
  b.raw_sheet_id,b.raw_sheet_name,b.detail_sheet_id,b.detail_sheet_name,b.notice_style_digest,b.origin_notice_identity,b.epoch_id,
  b.plan_json,b.plan_digest,b.item_count,n.stage_index,n.item_id,n.prior_ready_digest AS predecessor_ready_digest,
  b.detail_ready_digest AS plan_ready_digest,a.ready_status,a.ready_stamp,n.operation_token,n.lease_token,n.lease_until,
  n.pacing_limit,n.admitted_at,b.ledger_before_rows+(b.ledger_write_mode=''APPEND'') AS raw_rows
FROM first_plan b
JOIN serial_pilot_release_b_detail_continuations n ON n.round_id=b.round_id AND n.plan_digest=b.plan_digest
  AND n.stage_index BETWEEN 2 AND b.item_count AND n.item_id=json_extract(b.plan_json,''$[''||(n.stage_index-1)||'']'')
JOIN serial_pilot_release_b_detail_continuation_grants g ON g.grant_digest=n.grant_digest AND g.round_id=n.round_id
  AND g.owner_grant_digest=b.owner_grant_digest AND g.prior_operation_token=n.prior_operation_token AND g.prior_ready_digest=n.prior_ready_digest
  AND g.plan_digest=n.plan_digest AND g.stage_index=n.stage_index AND g.item_id=n.item_id
  AND g.approved_at<=n.admitted_at AND n.admitted_at<g.expires_at AND (g.revoked_at IS NULL OR n.admitted_at<=g.revoked_at)
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=n.prior_operation_token AND r.round_id=n.round_id
  AND r.stage_index=n.stage_index-1 AND r.next_stage=''DETAIL'' AND r.next_stage_index=n.stage_index AND r.next_item_id=n.item_id
  AND r.item_id=json_extract(b.plan_json,''$[''||(n.stage_index-2)||'']'') AND r.observation_digest=n.prior_ready_digest
  AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_b_detail_ready_attempts a ON a.operation_token=r.operation_token AND a.round_id=n.round_id
  AND a.stage_index=r.stage_index AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=r.operation_token AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at AND s.started_at<=r.verified_at
JOIN serial_pilot_release_b_detail_proofs prior_proof ON prior_proof.operation_token=r.operation_token AND prior_proof.round_id=n.round_id
  AND prior_proof.stage_index=r.stage_index AND prior_proof.item_id=r.item_id AND prior_proof.proof_digest=n.prior_proof_digest
JOIN stable_recovery_operations prior ON prior.operation_token=n.prior_operation_token AND prior.epoch_id=b.epoch_id
  AND prior.state=''VERIFIED'' AND prior.admitted_at=n.prior_admitted_at AND prior.verified_at=n.admitted_at
JOIN stable_recovery_operations current ON current.operation_token=n.operation_token AND current.epoch_id=b.epoch_id
  AND current.admitted_at=n.admitted_at
  AND ((current.state=''ADMITTED'' AND current.verified_at IS NULL)
    OR (current.state=''VERIFIED'' AND current.verified_at>=n.admitted_at))'),
 ('view','serial_pilot_release_b_detail_continuation_scope','serial_pilot_release_b_detail_continuation_scope',
  'CREATE VIEW serial_pilot_release_b_detail_continuation_scope AS
WITH ready AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_cursors WHERE next_stage=''DETAIL'')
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
  AND p.next_stage_index=p.stage_index+1 AND p.next_stage_index<=p.item_count
  AND p.next_item_id=json_extract(p.plan_json,''$[''||p.stage_index||'']'')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.prior_operation_token=p.operation_token
    OR (n.round_id=p.round_id AND n.stage_index=p.next_stage_index))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE''
    AND w.projection=''DETAIL'' AND w.entity_id=p.expense_id||''|''||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.spreadsheet_id=p.spreadsheet_id
    AND w.projection=''DETAIL'' AND w.entity_id=p.expense_id||''|''||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.spreadsheet_id=p.spreadsheet_id
    AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.expense_id||''|''||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.expense_id||''|''||p.next_item_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_detail_continuation_authority','serial_pilot_release_b_detail_continuation_authority',
  'CREATE VIEW serial_pilot_release_b_detail_continuation_authority AS
SELECT p.*,g.grant_digest AS continuation_grant_digest,g.worker_version AS continuation_worker,g.reader_digest AS continuation_reader,
  g.external_fence_digest AS continuation_fence
FROM serial_pilot_release_b_detail_continuation_scope p
JOIN serial_pilot_release_b_detail_continuation_grants g ON g.prior_operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.prior_ready_digest=p.observation_digest AND g.plan_digest=p.plan_digest
  AND g.stage_index=p.next_stage_index AND g.item_id=p.next_item_id AND p.verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_grants other
    WHERE (other.prior_operation_token=g.prior_operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_detail_continuation_intents','serial_pilot_release_b_detail_continuation_intents',
  'CREATE VIEW serial_pilot_release_b_detail_continuation_intents AS
SELECT n.*,b.spreadsheet_id,b.expense_id,b.trace_id,b.job_id,b.epoch_id,b.source_version
FROM serial_pilot_release_b_detail_continuations n
JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id'),
 ('trigger','serial_pilot_release_b_detail_continuation_grant_guard','serial_pilot_release_b_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_continuation_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.prior_operation_token=NEW.prior_operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_scope p
   WHERE p.operation_token=NEW.prior_operation_token AND p.round_id=NEW.round_id AND p.owner_grant_digest=NEW.owner_grant_digest
     AND p.observation_digest=NEW.prior_ready_digest AND p.plan_digest=NEW.plan_digest AND p.verified_at<=NEW.approved_at
     AND p.next_stage_index=NEW.stage_index AND p.next_item_id=NEW.item_id)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_grant_update','serial_pilot_release_b_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_continuation_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.prior_operation_token<>NEW.prior_operation_token OR OLD.prior_ready_digest<>NEW.prior_ready_digest OR OLD.plan_digest<>NEW.plan_digest
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.owner_grant_digest<>NEW.owner_grant_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_grant_no_delete','serial_pilot_release_b_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_continuation_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_guard','serial_pilot_release_b_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_guard
BEFORE INSERT ON serial_pilot_release_b_detail_continuations
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.rowid=NEW.rowid OR n.grant_digest=NEW.grant_digest
   OR n.prior_operation_token=NEW.prior_operation_token OR (n.round_id=NEW.round_id AND n.stage_index=NEW.stage_index)
   OR n.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR n.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
   WHERE a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_authority p
   WHERE p.operation_token=NEW.prior_operation_token AND p.round_id=NEW.round_id AND p.continuation_grant_digest=NEW.grant_digest
     AND p.observation_digest=NEW.prior_ready_digest AND p.detail_proof_digest=NEW.prior_proof_digest AND p.plan_digest=NEW.plan_digest
     AND p.next_stage_index=NEW.stage_index AND p.next_item_id=NEW.item_id AND p.lease_token=NEW.prior_lease_token
     AND p.lease_until=NEW.prior_lease_until AND p.admitted_at=NEW.prior_admitted_at AND p.pacing_limit=NEW.prior_pacing_limit
     AND unixepoch(NEW.admitted_at,''subsec'')-unixepoch(p.admitted_at,''subsec'')>=75)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_apply','serial_pilot_release_b_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_apply
AFTER INSERT ON serial_pilot_release_b_detail_continuations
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
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL continuation pacing unapplied'') END;
 UPDATE sync_jobs SET attempt_count=NEW.stage_index+2,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.job_id=sync_jobs.job_id AND i.expense_id=sync_jobs.entity_key
     AND i.source_version=sync_jobs.entity_version AND i.trace_id=sync_jobs.trace_id)
   AND entity_type=''EXPENSE'' AND status=''PROCESSING'' AND attempt_count=NEW.stage_index+1
   AND last_error IS NULL AND next_attempt_at IS NULL AND lease_token=NEW.prior_lease_token
   AND lease_until=NEW.prior_lease_until AND updated_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL continuation job unapplied'') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id)
   AND operation_token=NEW.prior_operation_token AND updated_at=NEW.prior_admitted_at AND state=''HELD''
   AND phase=''SERIAL_PILOT_ADOPTED'' AND review_reason IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL continuation claim unapplied'') END;
 UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_intents i
   WHERE i.operation_token=NEW.operation_token AND i.epoch_id=stable_recovery_operations.epoch_id)
   AND operation_token=NEW.prior_operation_token AND state=''ADMITTED'' AND verified_at IS NULL AND admitted_at=NEW.prior_admitted_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL continuation predecessor unapplied'') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT operation_token,epoch_id,''ADMITTED'',admitted_at FROM serial_pilot_release_b_detail_continuation_intents
   WHERE operation_token=NEW.operation_token;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL continuation operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_update','serial_pilot_release_b_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_continuations
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation immutable''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_delete','serial_pilot_release_b_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_continuations
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation retained''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=n.operation_token))
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation publication fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.detail_sheet_id
    AND m.entity_id=p.ledger_entity_id AND m.source_version=1 AND m.operation_token=p.operation_token
    AND m.marker=p.ledger_reservation_marker AND m.created_at=p.ledger_prepared_at
  WHERE NEW.spreadsheet_id=p.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=p.ledger_entity_id
    AND NEW.projection=''DETAIL'' AND NEW.state=''IN_FLIGHT'' AND NEW.source_version=1 AND NEW.source_digest=p.source_digest
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.updated_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation journal fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.source_version=1 AND NEW.sheet_id=p.detail_sheet_id
    AND NEW.operation_token=p.operation_token AND NEW.marker=p.ledger_reservation_marker AND NEW.created_at=p.ledger_prepared_at)
 OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
  JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=m.operation_token AND d.reservation_marker=m.marker
  WHERE m.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation marker fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_continuation_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations WHERE operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_prepared_identity p WHERE NEW.spreadsheet_id=p.spreadsheet_id
    AND NEW.entity_id=p.ledger_entity_id AND NEW.projection=''DETAIL'' AND NEW.operation_kind=''CONFIRM'' AND NEW.source_version=1
    AND NEW.sheet_id=p.detail_sheet_id AND NEW.sheet_name=p.detail_sheet_name AND NEW.operation_token=p.operation_token
    AND NEW.marker=p.ledger_marker AND NEW.target_row=p.ledger_target_row AND NEW.before_rows=p.ledger_before_rows
    AND NEW.write_mode=p.ledger_write_mode AND NEW.before_digest=p.ledger_before_digest
    AND NEW.payload_digest=p.ledger_payload_digest AND NEW.created_at=p.ledger_prepared_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL continuation evidence fenced''); END'))
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_continuation_integrity AS
SELECT verified FROM serial_pilot_release_b_detail_ready_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_catalogue);
