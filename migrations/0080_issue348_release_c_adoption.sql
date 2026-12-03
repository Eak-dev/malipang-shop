-- Exact C adoption from the retained B PARKED_UNADOPTED edge.
-- The receipt is the immutable first lease. It grants no Google write.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_adoption_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_park_reservations(round_id),
  c_job_id TEXT NOT NULL,
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_adoptions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_park_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_adoption_grants(grant_digest),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36),
  adopted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',adopted_at) IS adopted_at),
  lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',adopted_at,'+15 minutes') IS lease_until),
  pacing_admitted_ms INTEGER NOT NULL CHECK(pacing_admitted_ms>0)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_grant_insert
BEFORE INSERT ON serial_pilot_release_c_adoption_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_grants WHERE rowid=NEW.rowid OR grant_digest=NEW.grant_digest)
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_adoptions WHERE round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
    WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.parked_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,'release C adoption grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_grant_update
BEFORE UPDATE ON serial_pilot_release_c_adoption_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C adoption grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_adoption_grants
BEGIN SELECT RAISE(ABORT,'release C adoption grant retained'); END;

-- Shared by the pre-read, checked insert and same-token readback.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_adoption_scope AS
SELECT p.round_id,p.c_job_id,p.c_expense_id,p.c_claim_token,p.c_epoch_id,p.pause_style_digest,p.parked_at,
       b.spreadsheet_id,b.incident_fingerprint,b.origin_notice_stamp,b.origin_notice_identity,b.notice_sheet_id,
       cut.legacy_sheet_name AS notice_sheet_name,cut.continuous_sheet_id AS daily_sheet_id,cut.continuous_sheet_name AS daily_sheet_name,
       cut.raw_sheet_id,cut.raw_sheet_name,cut.detail_sheet_id,cut.detail_sheet_name,
       g.grant_digest,g.worker_version,g.writer_digest,g.external_fence_digest,j.trace_id
FROM serial_pilot_release_c_park_reservations p
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token
  AND b.notice_style_digest=p.pause_style_digest
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes s ON s.round_id=b.round_id AND s.spreadsheet_id=b.spreadsheet_id
  AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision
JOIN serial_pilot_release_b_unadopted unadopted ON unadopted.round_id=b.round_id
JOIN sync_jobs prior ON prior.job_id=b.job_id AND prior.entity_type='EXPENSE' AND prior.entity_key=b.expense_id
  AND prior.entity_version=1 AND prior.trace_id=b.trace_id AND prior.status='REVIEW'
  AND prior.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED' AND prior.updated_at=p.parked_at
  AND prior.attempt_count=0 AND prior.lease_token IS NULL AND prior.lease_until IS NULL
JOIN stable_recovery_epochs previous ON previous.epoch_id=b.epoch_id AND previous.state='CLOSED'
  AND previous.spreadsheet_id=b.spreadsheet_id AND previous.target_type='EXPENSE' AND previous.target_key=b.expense_id
  AND previous.target_version=1 AND previous.updated_at=p.parked_at
JOIN serial_pilot_round_items member ON member.round_id=p.round_id AND member.ordinal=1 AND member.job_id=p.c_job_id
JOIN serial_pilot_release_c_park_grants park_grant ON park_grant.grant_digest=p.grant_digest
  AND park_grant.round_id=p.round_id AND park_grant.c_job_id=p.c_job_id AND park_grant.c_expense_id=p.c_expense_id
  AND park_grant.worker_version=b.worker_version AND park_grant.writer_digest=b.writer_digest
JOIN serial_pilot_release_c_adoption_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=b.source_revision
JOIN expense_events e ON e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
  AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=b.posting_month
JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
  AND j.entity_version=1 AND j.trace_id=park_grant.c_trace_id
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=b.spreadsheet_id AND post.expense_id=p.c_expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=b.notice_sheet_id AND cut.continuous_sheet_id=b.daily_sheet_id
  AND cut.raw_sheet_id=b.raw_sheet_id AND cut.detail_sheet_id=b.detail_sheet_id
JOIN serial_pilot_release_b_writer_grants historical_grant ON historical_grant.grant_digest=b.owner_grant_digest
  AND historical_grant.round_id=b.round_id AND historical_grant.writer_digest=b.writer_digest
  AND historical_grant.provider_proof_digest=b.provider_proof_digest AND historical_grant.notice_style_digest=b.notice_style_digest
  AND historical_grant.notice_sheet_name=cut.legacy_sheet_name AND historical_grant.daily_sheet_name=cut.continuous_sheet_name
  AND historical_grant.raw_sheet_name=cut.raw_sheet_name AND historical_grant.detail_sheet_name=cut.detail_sheet_name
JOIN stable_recovery_epochs next ON next.epoch_id=p.c_epoch_id AND next.spreadsheet_id=b.spreadsheet_id
  AND next.state='ARMED' AND next.target_type='EXPENSE' AND next.target_key=p.c_expense_id AND next.target_version=1
  AND next.created_at=p.parked_at AND next.updated_at=p.parked_at
JOIN continuous_normal_recovery_admissions a ON a.epoch_id=next.epoch_id AND a.spreadsheet_id=next.spreadsheet_id
  AND a.expense_id=next.target_key AND a.source_version=next.target_version AND a.created_at=p.parked_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND b.posting_month=strftime('%Y-%m','now','+7 hours')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.c_expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.c_claim_token OR (w.entity_type='EXPENSE' AND
    (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.operation_token=p.c_claim_token OR (w.entity_type='EXPENSE' AND
    (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.entity_id=p.c_expense_id OR w.operation_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=p.c_expense_id OR w.operation_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.c_claim_token
    OR w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id=p.c_expense_id OR w.claim_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.expense_id=p.c_expense_id
    OR w.epoch_id=p.c_epoch_id OR w.operation_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index w WHERE w.entity_key=p.c_expense_id
    OR substr(w.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|');

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_unadopted AS
SELECT s.* FROM serial_pilot_release_c_adoption_scope s
JOIN sync_jobs j ON j.job_id=s.c_job_id AND j.status='PENDING' AND j.attempt_count=0 AND j.last_error IS NULL
  AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
JOIN stable_workbook_claims c ON c.spreadsheet_id=s.spreadsheet_id AND c.operation_token=s.c_claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
  AND c.review_reason IS NULL AND c.created_at=s.parked_at AND c.updated_at=s.parked_at
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_adoptions a WHERE a.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=s.c_claim_token OR o.epoch_id=s.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox other WHERE other.status='PROCESSING');

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_guard
BEFORE INSERT ON serial_pilot_release_c_adoptions
WHEN NEW.adopted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR abs(unixepoch(NEW.adopted_at,'subsec')*1000-NEW.pacing_admitted_ms)>5000
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_adoptions WHERE rowid=NEW.rowid OR round_id=NEW.round_id
   OR lease_token=NEW.lease_token OR grant_digest=NEW.grant_digest)
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_unadopted c
   JOIN stable_sheet_pacing p ON p.spreadsheet_id=c.spreadsheet_id AND p.last_admission_ms=NEW.pacing_admitted_ms
     AND p.window_minute=NEW.pacing_admitted_ms/60000 AND p.reserved_units>=52 AND p.total_admissions>0
   WHERE c.round_id=NEW.round_id AND c.grant_digest=NEW.grant_digest AND c.c_claim_token<>NEW.lease_token)
BEGIN SELECT RAISE(ABORT,'release C adoption unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_apply
AFTER INSERT ON serial_pilot_release_c_adoptions
BEGIN
  UPDATE sync_jobs SET status='PROCESSING',attempt_count=1,last_error=NULL,updated_at=NEW.adopted_at,
    next_attempt_at=NULL,lease_token=NEW.lease_token,lease_until=NEW.lease_until
    WHERE job_id=(SELECT c_job_id FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
      AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C adoption lease unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT c_claim_token,c_epoch_id,'ADMITTED',NEW.adopted_at FROM serial_pilot_release_c_park_reservations
    WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C adoption operation unapplied') END;
  UPDATE stable_workbook_claims SET notice_stamp=b.origin_notice_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.adopted_at
    FROM serial_pilot_release_c_park_reservations p JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
    WHERE p.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=p.c_claim_token AND stable_workbook_claims.state='HELD'
      AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED' AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C adoption notice unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_no_update
BEFORE UPDATE ON serial_pilot_release_c_adoptions
BEGIN SELECT RAISE(ABORT,'release C adoption immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_no_delete
BEFORE DELETE ON serial_pilot_release_c_adoptions
BEGIN SELECT RAISE(ABORT,'release C adoption immutable'); END;

-- Keep 0078's guards and allow only the three changes owned by an inserting
-- receipt. Their ordered preconditions cannot be recreated after the batch.
DROP TRIGGER IF EXISTS serial_pilot_release_c_job_update;
CREATE TRIGGER serial_pilot_release_c_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type='EXPENSE' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.last_error IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status='PROCESSING' AND NEW.attempt_count=1
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_job_id=OLD.job_id AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=p.c_claim_token OR o.epoch_id=p.c_epoch_id)))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_no_operation;
CREATE TRIGGER serial_pilot_release_c_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.admitted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_epoch_id=NEW.epoch_id AND p.c_claim_token=NEW.operation_token))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_claim_update;
CREATE TRIGGER serial_pilot_release_c_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_park_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.c_claim_token
       AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE p.c_claim_token=OLD.operation_token AND OLD.updated_at=p.parked_at
       AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity))
BEGIN SELECT RAISE(ABORT,'release C claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_adoption_integrity AS
SELECT verified FROM serial_pilot_release_c_park_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'serial_pilot_release_c_adoption_grant_insert','serial_pilot_release_c_adoption_grant_update',
  'serial_pilot_release_c_adoption_grant_no_delete','serial_pilot_release_c_adoption_guard','serial_pilot_release_c_adoption_apply',
  'serial_pilot_release_c_adoption_no_update','serial_pilot_release_c_adoption_no_delete','serial_pilot_release_c_adoption_no_operation_update'))=8
 AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND instr(sql,'serial_pilot_release_c_adoptions')>0
   AND name IN ('serial_pilot_release_c_job_update','serial_pilot_release_c_no_operation','serial_pilot_release_c_claim_update'))=3
 AND (SELECT count(*) FROM sqlite_schema WHERE type='view'
   AND name IN ('serial_pilot_release_c_adoption_scope','serial_pilot_release_c_unadopted'))=2;
