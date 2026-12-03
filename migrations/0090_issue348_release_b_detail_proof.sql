-- Read-only positive Google evidence for one exact previously spent B DETAIL item.

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_ledger_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  prepare_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_ledger_spends(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at
    AND expires_at>approved_at AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_proofs (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_ledger_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_proof_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ledger_spends(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_proof_spent AS
SELECT d.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,
  journal.updated_at AS ledger_journal_updated_at,writer.revoked_at AS writer_revoked_at,writer.expires_at AS writer_expires_at
FROM serial_pilot_release_b_detail_ledger_retained d
JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token
  AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
JOIN serial_pilot_release_b_detail_ledger_grants writer ON writer.grant_digest=d.grant_digest
  AND writer.round_id=d.round_id AND writer.owner_grant_digest=d.owner_grant_digest AND writer.stage_index=d.stage_index
  AND writer.operation_token=d.operation_token AND writer.lease_token=d.lease_token
  AND writer.plan_digest=d.plan_digest AND writer.pause_digest=d.pause_digest
  AND writer.approved_at<=s.started_at AND s.started_at<writer.expires_at AND s.started_at<d.lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN stable_projection_writes journal ON journal.rowid=d.ledger_journal_rowid;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_proof_scope AS
WITH spent AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT p.*
FROM spent p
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
WHERE (p.writer_revoked_at IS NOT NULL OR p.writer_expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND p.source_version=1 AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid<>p.ledger_journal_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE' AND w.projection='DETAIL'
      AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid<>p.ledger_evidence_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection='DETAIL' AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.rowid<>p.ledger_marker_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.ledger_entity_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_proof_authority AS
SELECT p.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence
FROM serial_pilot_release_b_detail_proof_scope p
JOIN serial_pilot_release_b_detail_proof_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id AND g.stage_index=p.stage_index
  AND g.owner_grant_digest=p.owner_grant_digest AND g.lease_token=p.lease_token
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest AND p.ledger_started_at<=g.approved_at
  AND (p.writer_revoked_at<=g.approved_at OR p.writer_expires_at<=g.approved_at)
  AND g.prepare_token=p.ledger_prepare_token AND g.dispatch_token=p.ledger_dispatch_token AND g.request_digest=p.ledger_request_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_grants other WHERE
    (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proofs p WHERE p.operation_token=NEW.operation_token
    OR (p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.lease_token=NEW.lease_token
   AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest AND p.owner_grant_digest=NEW.owner_grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_started_at<=NEW.approved_at AND p.ledger_state='IN_FLIGHT'
   AND (p.writer_revoked_at<=NEW.approved_at OR p.writer_expires_at<=NEW.approved_at))
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.operation_token<>NEW.operation_token OR OLD.stage_index<>NEW.stage_index OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.prepare_token<>NEW.prepare_token OR OLD.dispatch_token<>NEW.dispatch_token
 OR OLD.request_digest<>NEW.request_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_proof_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_guard
BEFORE INSERT ON serial_pilot_release_b_detail_proofs
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proofs r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index)
   OR r.grant_digest=NEW.grant_digest OR r.prepare_token=NEW.prepare_token OR r.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id
   AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_state='IN_FLIGHT' AND p.ledger_journal_updated_at=p.ledger_prepared_at
   AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id
     AND i.entity_type='EXPENSE' AND i.entity_id=p.ledger_entity_id AND i.projection='DETAIL'))
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof rejected'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_apply
AFTER INSERT ON serial_pilot_release_b_detail_proofs
BEGIN
 UPDATE stable_projection_writes SET state='VERIFIED',updated_at=NEW.verified_at
   WHERE rowid=(SELECT p.ledger_journal_rowid FROM serial_pilot_release_b_detail_proof_authority p
     WHERE p.operation_token=NEW.operation_token AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
     AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest AND p.ledger_state='IN_FLIGHT');
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL proof journal unapplied') END;
 INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
   source_version,source_digest,preimage_width,preimage_digest,created_at)
   SELECT spreadsheet_id,'EXPENSE',ledger_entity_id,'DETAIL',detail_sheet_id,detail_sheet_name,source_version,source_digest,26,NEW.preimage_digest,NEW.verified_at
   FROM serial_pilot_release_b_detail_proof_authority WHERE operation_token=NEW.operation_token AND proof_grant_digest=NEW.grant_digest
   AND ledger_prepare_token=NEW.prepare_token AND ledger_dispatch_token=NEW.dispatch_token AND ledger_request_digest=NEW.request_digest
   AND ledger_state='VERIFIED' AND ledger_journal_updated_at=NEW.verified_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL proof preimage unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_proofs
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_proofs
BEGIN SELECT RAISE(ABORT,'release B DETAIL proof retained'); END;

-- Keep the original DAILY and RAW exceptions while permitting the typed DETAIL proof.
DROP TRIGGER IF EXISTS serial_pilot_release_b_daily_no_projection_update;
CREATE TRIGGER serial_pilot_release_b_daily_no_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE OLD.operation_token=b.claim_token OR NEW.operation_token=b.claim_token OR
    (OLD.spreadsheet_id=b.spreadsheet_id AND OLD.entity_type='EXPENSE'
      AND (OLD.entity_id=b.expense_id OR substr(OLD.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')) OR
    EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id
      AND a.operation_token IN (OLD.operation_token,NEW.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.state='IN_FLIGHT' AND NEW.state='VERIFIED' AND EXISTS(
   SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates i
   JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token AND p.grant_digest=i.grant_digest
   WHERE i.projection_rowid=OLD.rowid AND p.verified_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection='EXPENSE_RAW' AND NEW.projection=OLD.projection
   AND OLD.state='IN_FLIGHT' AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p JOIN serial_pilot_release_b_raw_proofs r
      ON r.round_id=p.round_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.raw_operation_token=OLD.operation_token AND p.raw_operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection='DETAIL' AND NEW.projection=OLD.projection
   AND OLD.state='IN_FLIGHT' AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p JOIN serial_pilot_release_b_detail_proofs r
      ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
      AND r.item_id=p.item_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.operation_token=OLD.operation_token AND p.operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity))
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_proof_preimage_fence
BEFORE INSERT ON stable_expense_projection_preimages
WHEN NEW.projection='DETAIL' AND NEW.entity_type='EXPENSE'
 AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.spreadsheet_id=NEW.spreadsheet_id
   AND substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p JOIN serial_pilot_release_b_detail_proofs r
   ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
   AND r.item_id=p.item_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
   AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
   WHERE p.spreadsheet_id=NEW.spreadsheet_id AND p.ledger_entity_id=NEW.entity_id AND p.detail_sheet_id=NEW.sheet_id
     AND p.detail_sheet_name=NEW.sheet_name AND p.source_version=NEW.source_version AND p.source_digest=NEW.source_digest
     AND p.ledger_state='VERIFIED' AND p.ledger_journal_updated_at=r.verified_at
     AND NEW.preimage_width=26 AND r.preimage_digest=NEW.preimage_digest AND r.verified_at=NEW.created_at
     AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity))
BEGIN SELECT RAISE(ABORT,'release B DETAIL preimage fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_b_raw_proof_integrity;
CREATE VIEW serial_pilot_release_b_raw_proof_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_raw_proof_scope','serial_pilot_release_b_raw_proof_scope',
  'CREATE VIEW serial_pilot_release_b_raw_proof_scope AS
SELECT d.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,journal.updated_at AS ledger_journal_updated_at
FROM serial_pilot_release_b_raw_ledger_retained d
JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.ledger_prepare_token
  AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
JOIN serial_pilot_release_b_raw_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=d.round_id
  AND writer.operation_token=d.raw_operation_token AND writer.lease_token=d.raw_lease_token AND writer.pause_digest=d.pause_digest
  AND writer.approved_at<=s.started_at AND s.started_at<writer.expires_at AND s.started_at<d.raw_lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
  AND (writer.revoked_at IS NOT NULL OR writer.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
JOIN stable_projection_writes journal ON journal.rowid=d.ledger_journal_rowid
JOIN serial_pilot_rounds round ON round.round_id=d.round_id AND round.state=''OPEN''
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=d.round_id AND scope.spreadsheet_id=d.spreadsheet_id
  AND scope.fingerprint=d.incident_fingerprint AND scope.source_revision=d.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=d.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state=''ACTIVE''
JOIN expense_events expense ON expense.expense_id=d.expense_id AND expense.version=1 AND expense.status=''CONFIRMED''
  AND date(expense.transaction_date,''+0 days'')=expense.transaction_date AND substr(expense.transaction_date,1,7)=d.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=d.spreadsheet_id AND post.expense_id=d.expense_id
JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=d.spreadsheet_id AND cutover.state=''ACTIVE''
  AND cutover.legacy_sheet_id=d.notice_sheet_id AND cutover.legacy_sheet_name=d.notice_sheet_name
  AND cutover.continuous_sheet_id=d.daily_sheet_id AND cutover.continuous_sheet_name=d.daily_sheet_name
  AND cutover.raw_sheet_id=d.raw_sheet_id AND cutover.raw_sheet_name=d.raw_sheet_name
  AND cutover.detail_sheet_id=d.detail_sheet_id AND cutover.detail_sheet_name=d.detail_sheet_name
JOIN stable_recovery_epochs epoch ON epoch.epoch_id=d.epoch_id AND epoch.state=''ARMED''
  AND epoch.spreadsheet_id=d.spreadsheet_id AND epoch.target_type=''EXPENSE'' AND epoch.target_key=d.expense_id AND epoch.target_version=1
JOIN continuous_normal_recovery_admissions normal ON normal.epoch_id=epoch.epoch_id AND normal.spreadsheet_id=epoch.spreadsheet_id
  AND normal.expense_id=epoch.target_key AND normal.source_version=epoch.target_version
JOIN sync_jobs job ON job.job_id=d.job_id AND job.entity_type=''EXPENSE'' AND job.entity_key=d.expense_id AND job.entity_version=1
  AND job.trace_id=d.trace_id AND job.status=''PROCESSING'' AND job.attempt_count=2 AND job.last_error IS NULL AND job.next_attempt_at IS NULL
  AND job.lease_token=d.raw_lease_token AND job.lease_until=d.raw_lease_until AND job.updated_at=d.raw_admitted_at
JOIN stable_workbook_claims claim ON claim.spreadsheet_id=d.spreadsheet_id AND claim.operation_token=d.raw_operation_token
  AND claim.state=''HELD'' AND claim.phase=''SERIAL_PILOT_ADOPTED'' AND claim.review_reason IS NULL
  AND claim.notice_stamp IS NULL AND claim.notice_identity IS NULL AND claim.updated_at=d.raw_admitted_at
JOIN stable_recovery_operations op ON op.operation_token=d.raw_operation_token AND op.epoch_id=d.epoch_id
  AND op.state=''ADMITTED'' AND op.admitted_at=d.raw_admitted_at AND op.verified_at IS NULL
JOIN stable_sheet_pacing pacing ON pacing.spreadsheet_id=d.spreadsheet_id
  AND pacing.last_admission_ms=CAST(round(unixepoch(d.raw_admitted_at,''subsec'')*1000) AS INTEGER)
  AND pacing.window_minute=CAST(unixepoch(d.raw_admitted_at)/60 AS INTEGER) AND pacing.reserved_units BETWEEN 52 AND d.pacing_limit
WHERE d.source_version=1 AND d.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=d.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=d.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=d.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources m WHERE m.entity_type=''EXPENSE'' AND m.entity_id=d.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type=''EXPENSE'' AND j.entity_key=d.expense_id AND j.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||d.expense_id||'':1'',''EXPENSE:''||d.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE'' AND
    (w.entity_id=d.expense_id OR substr(w.entity_id,1,length(d.expense_id)+1)=d.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=d.expense_id
    OR substr(j.entity_key,1,length(d.expense_id)+1)=d.expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid NOT IN (d.projection_rowid,d.ledger_journal_rowid)
    AND (w.operation_token IN (d.claim_token,d.raw_operation_token) OR (w.entity_type=''EXPENSE'' AND
      (w.entity_id=d.expense_id OR substr(w.entity_id,1,length(d.expense_id)+1)=d.expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid NOT IN (d.marker_rowid,d.ledger_marker_rowid)
    AND (m.operation_token IN (d.claim_token,d.raw_operation_token) OR m.entity_id=d.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>d.evidence_rowid
    AND (w.operation_token IN (d.claim_token,d.raw_operation_token) OR w.entity_id=d.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid<>d.ledger_evidence_rowid
    AND (w.operation_token IN (d.claim_token,d.raw_operation_token) OR w.entity_id=d.expense_id
      OR substr(w.entity_id,1,length(d.expense_id)+1)=d.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token IN (d.claim_token,d.raw_operation_token) OR w.entity_id=d.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.epoch_id=d.epoch_id OR w.expense_id=d.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=d.expense_id)
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=d.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_raw_proof_authority','serial_pilot_release_b_raw_proof_authority',
  'CREATE VIEW serial_pilot_release_b_raw_proof_authority AS
SELECT p.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence
FROM serial_pilot_release_b_raw_proof_scope p
JOIN serial_pilot_release_b_raw_proof_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.prepare_token=p.ledger_prepare_token AND g.dispatch_token=p.ledger_dispatch_token AND g.request_digest=p.ledger_request_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_raw_proof_grant_guard','serial_pilot_release_b_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proofs p WHERE p.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_started_at<=NEW.approved_at AND p.ledger_state=''IN_FLIGHT'')
BEGIN SELECT RAISE(ABORT,''release B RAW proof grant unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_grant_update','serial_pilot_release_b_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.prepare_token<>NEW.prepare_token OR OLD.dispatch_token<>NEW.dispatch_token
 OR OLD.request_digest<>NEW.request_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B RAW proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_grant_no_delete','serial_pilot_release_b_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_proof_grants
BEGIN SELECT RAISE(ABORT,''release B RAW proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_guard','serial_pilot_release_b_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_guard
BEFORE INSERT ON serial_pilot_release_b_raw_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proofs r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.grant_digest=NEW.grant_digest OR r.prepare_token=NEW.prepare_token OR r.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p WHERE p.round_id=NEW.round_id
   AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_state=''IN_FLIGHT'' AND p.ledger_journal_updated_at=p.ledger_prepared_at
   AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id
     AND i.entity_type=''EXPENSE'' AND i.entity_id=p.expense_id AND i.projection=''EXPENSE_RAW''))
BEGIN SELECT RAISE(ABORT,''release B RAW proof rejected''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_apply','serial_pilot_release_b_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_apply
AFTER INSERT ON serial_pilot_release_b_raw_proofs
BEGIN
 UPDATE stable_projection_writes SET state=''VERIFIED'',updated_at=NEW.verified_at
   WHERE rowid=(SELECT p.ledger_journal_rowid FROM serial_pilot_release_b_raw_proof_authority p
     WHERE p.round_id=NEW.round_id AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
     AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest AND p.ledger_state=''IN_FLIGHT'');
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW proof journal unapplied'') END;
 INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
   source_version,source_digest,preimage_width,preimage_digest,created_at)
   SELECT spreadsheet_id,''EXPENSE'',expense_id,''EXPENSE_RAW'',raw_sheet_id,raw_sheet_name,1,source_digest,26,NEW.preimage_digest,NEW.verified_at
   FROM serial_pilot_release_b_raw_proof_authority WHERE round_id=NEW.round_id AND proof_grant_digest=NEW.grant_digest
   AND ledger_prepare_token=NEW.prepare_token AND ledger_dispatch_token=NEW.dispatch_token AND ledger_request_digest=NEW.request_digest
   AND ledger_state=''VERIFIED'' AND ledger_journal_updated_at=NEW.verified_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW proof preimage unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_raw_proof_no_update','serial_pilot_release_b_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_proofs
BEGIN SELECT RAISE(ABORT,''release B RAW proof immutable''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_no_delete','serial_pilot_release_b_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_proofs
BEGIN SELECT RAISE(ABORT,''release B RAW proof retained''); END'),
 ('trigger','serial_pilot_release_b_daily_no_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_daily_no_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE OLD.operation_token=b.claim_token OR NEW.operation_token=b.claim_token OR
    (OLD.spreadsheet_id=b.spreadsheet_id AND OLD.entity_type=''EXPENSE''
      AND (OLD.entity_id=b.expense_id OR substr(OLD.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|'')) OR
    EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id
      AND a.operation_token IN (OLD.operation_token,NEW.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED'' AND EXISTS(
   SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates i
   JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token AND p.grant_digest=i.grant_digest
   WHERE i.projection_rowid=OLD.rowid AND p.verified_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection=''EXPENSE_RAW'' AND NEW.projection=OLD.projection
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p JOIN serial_pilot_release_b_raw_proofs r
      ON r.round_id=p.round_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.raw_operation_token=OLD.operation_token AND p.raw_operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection=''DETAIL'' AND NEW.projection=OLD.projection
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p JOIN serial_pilot_release_b_detail_proofs r
      ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
      AND r.item_id=p.item_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.operation_token=OLD.operation_token AND p.operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_raw_proof_preimage_fence','stable_expense_projection_preimages',
  'CREATE TRIGGER serial_pilot_release_b_raw_proof_preimage_fence
BEFORE INSERT ON stable_expense_projection_preimages
WHEN NEW.projection=''EXPENSE_RAW'' AND NEW.entity_type=''EXPENSE''
 AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.spreadsheet_id=NEW.spreadsheet_id AND b.expense_id=NEW.entity_id)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p JOIN serial_pilot_release_b_raw_proofs r
   ON r.round_id=p.round_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
   AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
   WHERE p.spreadsheet_id=NEW.spreadsheet_id AND p.expense_id=NEW.entity_id AND p.raw_sheet_id=NEW.sheet_id
     AND p.raw_sheet_name=NEW.sheet_name AND p.source_version=NEW.source_version AND p.source_digest=NEW.source_digest
     AND p.ledger_state=''VERIFIED'' AND p.ledger_journal_updated_at=r.verified_at
     AND NEW.preimage_width=26 AND r.preimage_digest=NEW.preimage_digest AND r.verified_at=NEW.created_at)
BEGIN SELECT RAISE(ABORT,''release B RAW preimage fenced''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
), canonical(name,tbl_name) AS (VALUES
  ('stable_projection_transition','stable_projection_writes'),
  ('stable_projection_no_delete','stable_projection_writes'),
  ('stable_projection_no_replace','stable_projection_writes'),
  ('stable_expense_preimage_verified_source','stable_expense_projection_preimages'),
  ('stable_expense_preimage_no_replace','stable_expense_projection_preimages'),
  ('stable_expense_preimage_no_update','stable_expense_projection_preimages'),
  ('stable_expense_preimage_no_delete','stable_expense_projection_preimages')
)
SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition))
 AND NOT EXISTS(SELECT 1 FROM canonical c WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=c.name AND s.tbl_name=c.tbl_name));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_proof_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_detail_proof_spent','serial_pilot_release_b_detail_proof_spent',
  'CREATE VIEW serial_pilot_release_b_detail_proof_spent AS
SELECT d.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,
  journal.updated_at AS ledger_journal_updated_at,writer.revoked_at AS writer_revoked_at,writer.expires_at AS writer_expires_at
FROM serial_pilot_release_b_detail_ledger_retained d
JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token
  AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
JOIN serial_pilot_release_b_detail_ledger_grants writer ON writer.grant_digest=d.grant_digest
  AND writer.round_id=d.round_id AND writer.owner_grant_digest=d.owner_grant_digest AND writer.stage_index=d.stage_index
  AND writer.operation_token=d.operation_token AND writer.lease_token=d.lease_token
  AND writer.plan_digest=d.plan_digest AND writer.pause_digest=d.pause_digest
  AND writer.approved_at<=s.started_at AND s.started_at<writer.expires_at AND s.started_at<d.lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN stable_projection_writes journal ON journal.rowid=d.ledger_journal_rowid'),
 ('view','serial_pilot_release_b_detail_proof_scope','serial_pilot_release_b_detail_proof_scope',
  'CREATE VIEW serial_pilot_release_b_detail_proof_scope AS
WITH spent AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT p.*
FROM spent p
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
WHERE (p.writer_revoked_at IS NOT NULL OR p.writer_expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
  AND p.source_version=1 AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.rowid<>p.ledger_journal_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE'' AND w.projection=''DETAIL''
      AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.rowid<>p.ledger_evidence_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.projection=''DETAIL'' AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.rowid<>p.ledger_marker_rowid
    AND (w.operation_token=p.operation_token
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.sheet_id=p.detail_sheet_id AND w.entity_id=p.ledger_entity_id)))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j WHERE j.entity_key=p.ledger_entity_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_detail_proof_authority','serial_pilot_release_b_detail_proof_authority',
  'CREATE VIEW serial_pilot_release_b_detail_proof_authority AS
SELECT p.*,g.grant_digest AS proof_grant_digest,g.worker_version AS proof_worker,g.reader_digest AS proof_reader,
  g.external_fence_digest AS proof_fence
FROM serial_pilot_release_b_detail_proof_scope p
JOIN serial_pilot_release_b_detail_proof_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id AND g.stage_index=p.stage_index
  AND g.owner_grant_digest=p.owner_grant_digest AND g.lease_token=p.lease_token
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest AND p.ledger_started_at<=g.approved_at
  AND (p.writer_revoked_at<=g.approved_at OR p.writer_expires_at<=g.approved_at)
  AND g.prepare_token=p.ledger_prepare_token AND g.dispatch_token=p.ledger_dispatch_token AND g.request_digest=p.ledger_request_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_grants other WHERE
    (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_detail_proof_grant_guard','serial_pilot_release_b_detail_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proofs p WHERE p.operation_token=NEW.operation_token
    OR (p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.lease_token=NEW.lease_token
   AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest AND p.owner_grant_digest=NEW.owner_grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_started_at<=NEW.approved_at AND p.ledger_state=''IN_FLIGHT''
   AND (p.writer_revoked_at<=NEW.approved_at OR p.writer_expires_at<=NEW.approved_at))
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_grant_update','serial_pilot_release_b_detail_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.operation_token<>NEW.operation_token OR OLD.stage_index<>NEW.stage_index OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.prepare_token<>NEW.prepare_token OR OLD.dispatch_token<>NEW.dispatch_token
 OR OLD.request_digest<>NEW.request_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_grant_no_delete','serial_pilot_release_b_detail_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_proof_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_guard','serial_pilot_release_b_detail_proofs',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_guard
BEFORE INSERT ON serial_pilot_release_b_detail_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proofs r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index)
   OR r.grant_digest=NEW.grant_digest OR r.prepare_token=NEW.prepare_token OR r.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id
   AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id
   AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest
   AND p.ledger_state=''IN_FLIGHT'' AND p.ledger_journal_updated_at=p.ledger_prepared_at
   AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id
     AND i.entity_type=''EXPENSE'' AND i.entity_id=p.ledger_entity_id AND i.projection=''DETAIL''))
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof rejected''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_apply','serial_pilot_release_b_detail_proofs',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_apply
AFTER INSERT ON serial_pilot_release_b_detail_proofs
BEGIN
 UPDATE stable_projection_writes SET state=''VERIFIED'',updated_at=NEW.verified_at
   WHERE rowid=(SELECT p.ledger_journal_rowid FROM serial_pilot_release_b_detail_proof_authority p
     WHERE p.operation_token=NEW.operation_token AND p.proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
     AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest AND p.ledger_state=''IN_FLIGHT'');
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL proof journal unapplied'') END;
 INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
   source_version,source_digest,preimage_width,preimage_digest,created_at)
   SELECT spreadsheet_id,''EXPENSE'',ledger_entity_id,''DETAIL'',detail_sheet_id,detail_sheet_name,source_version,source_digest,26,NEW.preimage_digest,NEW.verified_at
   FROM serial_pilot_release_b_detail_proof_authority WHERE operation_token=NEW.operation_token AND proof_grant_digest=NEW.grant_digest
   AND ledger_prepare_token=NEW.prepare_token AND ledger_dispatch_token=NEW.dispatch_token AND ledger_request_digest=NEW.request_digest
   AND ledger_state=''VERIFIED'' AND ledger_journal_updated_at=NEW.verified_at;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL proof preimage unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_detail_proof_no_update','serial_pilot_release_b_detail_proofs',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_proofs
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof immutable''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_no_delete','serial_pilot_release_b_detail_proofs',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_proofs
BEGIN SELECT RAISE(ABORT,''release B DETAIL proof retained''); END'),
 ('trigger','serial_pilot_release_b_daily_no_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_daily_no_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE OLD.operation_token=b.claim_token OR NEW.operation_token=b.claim_token OR
    (OLD.spreadsheet_id=b.spreadsheet_id AND OLD.entity_type=''EXPENSE''
      AND (OLD.entity_id=b.expense_id OR substr(OLD.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|'')) OR
    EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id
      AND a.operation_token IN (OLD.operation_token,NEW.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED'' AND EXISTS(
   SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates i
   JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token AND p.grant_digest=i.grant_digest
   WHERE i.projection_rowid=OLD.rowid AND p.verified_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection=''EXPENSE_RAW'' AND NEW.projection=OLD.projection
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p JOIN serial_pilot_release_b_raw_proofs r
      ON r.round_id=p.round_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.raw_operation_token=OLD.operation_token AND p.raw_operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.projection=''DETAIL'' AND NEW.projection=OLD.projection
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p JOIN serial_pilot_release_b_detail_proofs r
      ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
      AND r.item_id=p.item_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
      AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
    WHERE p.ledger_journal_rowid=OLD.rowid AND p.operation_token=OLD.operation_token AND p.operation_token=NEW.operation_token
      AND p.ledger_prepared_at=OLD.updated_at AND r.verified_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_proof_preimage_fence','stable_expense_projection_preimages',
  'CREATE TRIGGER serial_pilot_release_b_detail_proof_preimage_fence
BEFORE INSERT ON stable_expense_projection_preimages
WHEN NEW.projection=''DETAIL'' AND NEW.entity_type=''EXPENSE''
 AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.spreadsheet_id=NEW.spreadsheet_id
   AND substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|'')
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p JOIN serial_pilot_release_b_detail_proofs r
   ON r.operation_token=p.operation_token AND r.round_id=p.round_id AND r.stage_index=p.stage_index
   AND r.item_id=p.item_id AND r.grant_digest=p.proof_grant_digest AND r.prepare_token=p.ledger_prepare_token
   AND r.dispatch_token=p.ledger_dispatch_token AND r.request_digest=p.ledger_request_digest
   WHERE p.spreadsheet_id=NEW.spreadsheet_id AND p.ledger_entity_id=NEW.entity_id AND p.detail_sheet_id=NEW.sheet_id
     AND p.detail_sheet_name=NEW.sheet_name AND p.source_version=NEW.source_version AND p.source_digest=NEW.source_digest
     AND p.ledger_state=''VERIFIED'' AND p.ledger_journal_updated_at=r.verified_at
     AND NEW.preimage_width=26 AND r.preimage_digest=NEW.preimage_digest AND r.verified_at=NEW.created_at
     AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity))
BEGIN SELECT RAISE(ABORT,''release B DETAIL preimage fenced''); END'))
SELECT verified FROM serial_pilot_release_b_detail_ledger_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));
