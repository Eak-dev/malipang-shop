-- Storage and containment only. The authenticated provider-proof action and
-- normal queue integration must both be implemented before this is used.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_reservations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  spreadsheet_id TEXT NOT NULL,
  incident_fingerprint TEXT NOT NULL CHECK(length(incident_fingerprint)=64 AND incident_fingerprint NOT GLOB '*[^a-f0-9]*'),
  origin_job_id TEXT NOT NULL,
  origin_claim_token TEXT NOT NULL,
  origin_notice_stamp TEXT NOT NULL CHECK(length(origin_notice_stamp) BETWEEN 1 AND 128),
  origin_notice_identity TEXT NOT NULL CHECK(length(origin_notice_identity) BETWEEN 1 AND 1024),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  ordinal INTEGER NOT NULL CHECK(ordinal=0),
  job_id TEXT NOT NULL UNIQUE,
  expense_id TEXT NOT NULL CHECK(length(expense_id) BETWEEN 1 AND 256),
  source_version INTEGER NOT NULL CHECK(source_version=1),
  trace_id TEXT NOT NULL CHECK(length(trace_id)>0),
  posting_month TEXT NOT NULL CHECK(posting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  daily_sheet_id INTEGER NOT NULL CHECK(daily_sheet_id>=0),
  raw_sheet_id INTEGER NOT NULL CHECK(raw_sheet_id>=0),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id>=0),
  notice_sheet_id INTEGER NOT NULL CHECK(notice_sheet_id>=0),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  owner_grant_digest TEXT NOT NULL CHECK(length(owner_grant_digest)=64 AND owner_grant_digest NOT GLOB '*[^a-f0-9]*'),
  provider_proof_digest TEXT NOT NULL CHECK(length(provider_proof_digest)=64 AND provider_proof_digest NOT GLOB '*[^a-f0-9]*'),
  notice_style_digest TEXT NOT NULL CHECK(length(notice_style_digest)=64 AND notice_style_digest NOT GLOB '*[^a-f0-9]*'),
  claim_token TEXT NOT NULL UNIQUE CHECK(length(claim_token)=36 AND claim_token<>origin_claim_token),
  epoch_id TEXT NOT NULL UNIQUE CHECK(epoch_id='normal_scoped348_'||round_id),
  audit_id TEXT NOT NULL UNIQUE CHECK(audit_id='issue348:release-b:'||round_id),
  reserved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',reserved_at) IS reserved_at),
  UNIQUE(expense_id,source_version),
  UNIQUE(spreadsheet_id,origin_claim_token),
  FOREIGN KEY(round_id,job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_reservation_guard
BEFORE INSERT ON serial_pilot_release_b_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.rowid=NEW.rowid
  OR b.round_id=NEW.round_id OR b.job_id=NEW.job_id OR b.claim_token=NEW.claim_token
  OR (b.expense_id=NEW.expense_id AND b.source_version=NEW.source_version)
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND b.origin_claim_token=NEW.origin_claim_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_integrity)
 OR EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=NEW.round_id)
 OR EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_held_origin a
   JOIN serial_pilot_release_round_scopes scope ON scope.round_id=a.round_id AND scope.source_revision=NEW.source_revision
   JOIN expense_events source ON source.expense_id=a.incident_expense_id AND source.version=a.incident_version
      AND source.status='CONFIRMED'
   JOIN stable_workbook_claims old ON old.spreadsheet_id=a.spreadsheet_id AND old.operation_token=a.incident_token
      AND old.review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'
      AND old.notice_stamp=NEW.origin_notice_stamp AND old.notice_identity=NEW.origin_notice_identity
   JOIN serial_pilot_round_items i ON i.round_id=a.round_id AND i.ordinal=0 AND i.job_id=NEW.job_id
   JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=NEW.expense_id
      AND j.entity_version=1 AND j.trace_id=NEW.trace_id AND j.status='PENDING' AND j.attempt_count=0
      AND j.last_error IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=1 AND e.status='CONFIRMED'
      AND length(e.transaction_date)=10 AND date(e.transaction_date,'+0 days')=e.transaction_date
      AND substr(e.transaction_date,1,7)=NEW.posting_month AND NEW.posting_month=strftime('%Y-%m','now','+7 hours')
   JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=a.spreadsheet_id AND p.expense_id=e.expense_id
   JOIN continuous_daily_cutovers c ON c.spreadsheet_id=p.spreadsheet_id AND c.state='ACTIVE'
      AND c.continuous_sheet_id=NEW.daily_sheet_id AND c.raw_sheet_id=NEW.raw_sheet_id AND c.detail_sheet_id=NEW.detail_sheet_id
   WHERE a.round_id=NEW.round_id AND a.state='OPEN' AND a.spreadsheet_id=NEW.spreadsheet_id
     AND a.fingerprint=NEW.incident_fingerprint AND a.incident_job_id=NEW.origin_job_id
     AND a.incident_token=NEW.origin_claim_token AND a.preimage_digest=NEW.preimage_digest
     AND a.revision=NEW.source_revision AND a.incident_expense_id<>e.expense_id)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token=NEW.claim_token)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=NEW.epoch_id
   OR (e.spreadsheet_id=NEW.spreadsheet_id
     AND (e.state IN ('ARMED','REVIEW') OR (e.target_type='EXPENSE' AND e.target_key=NEW.expense_id AND e.target_version=1))))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id
   WHERE e.spreadsheet_id=NEW.spreadsheet_id AND o.state='ADMITTED')
 OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=NEW.expense_id AND j.entity_version<>1)
 OR EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
   AND f.job_key IN ('EXPENSE:'||NEW.expense_id||':1','EXPENSE:'||NEW.expense_id||':2'))
 OR EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE'
   AND (p.entity_id=NEW.expense_id OR substr(p.entity_id,1,length(NEW.expense_id)+1)=NEW.expense_id||'|'))
 OR EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE'
   AND (p.entity_id=NEW.expense_id OR substr(p.entity_id,1,length(NEW.expense_id)+1)=NEW.expense_id||'|'))
 OR EXISTS(SELECT 1 FROM sheet_row_index i
   WHERE i.entity_key=NEW.expense_id OR substr(i.entity_key,1,length(NEW.expense_id)+1)=NEW.expense_id||'|')
BEGIN SELECT RAISE(ABORT,'release B reservation unverified'); END;

-- The receipt, claim swap, epoch and normal admission commit together. The
-- typed receipt is the audit record and does not consume a legacy #296 slot.
-- This claim phase is already rejected by ordinary workers. A's notice pins
-- stay on the receipt. The new claim's empty notice is not adoption evidence.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_reservation_apply
AFTER INSERT ON serial_pilot_release_b_reservations
BEGIN
  DELETE FROM stable_workbook_claims WHERE spreadsheet_id=NEW.spreadsheet_id
    AND operation_token=NEW.origin_claim_token AND state='REVIEW' AND phase='OPERATION'
    AND review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'
    AND notice_stamp=NEW.origin_notice_stamp AND notice_identity=NEW.origin_notice_identity;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B claim swap unverified') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    VALUES(NEW.spreadsheet_id,NEW.claim_token,'HELD','SERIAL_PILOT_ADOPTED',NEW.reserved_at,NEW.reserved_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B claim swap unverified') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    VALUES(NEW.epoch_id,NEW.spreadsheet_id,'ARMED','EXPENSE',NEW.expense_id,1,NEW.reserved_at,NEW.reserved_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B epoch unverified') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    VALUES(NEW.epoch_id,NEW.spreadsheet_id,NEW.expense_id,1,NEW.reserved_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B admission unverified') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_reservation_no_update
BEFORE UPDATE ON serial_pilot_release_b_reservations
BEGIN SELECT RAISE(ABORT,'release B reservation immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_reservation_no_delete
BEFORE DELETE ON serial_pilot_release_b_reservations
BEGIN SELECT RAISE(ABORT,'release B reservation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_close_fence
BEFORE INSERT ON serial_pilot_release_round_closes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B reservation requires typed close proof'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_retire_fence
BEFORE INSERT ON serial_pilot_release_round_retirements
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B reservation prevents retirement'); END;

-- The normal queue consumer must insert this once for the reservation it has
-- verified. Inserting and applying the first lease are the same statement.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_first_leases (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_reservations(round_id),
  job_id TEXT NOT NULL UNIQUE,
  epoch_id TEXT NOT NULL UNIQUE,
  stage TEXT NOT NULL CHECK(stage='DAILY'),
  worker_version TEXT NOT NULL,
  writer_digest TEXT NOT NULL,
  owner_grant_digest TEXT NOT NULL,
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36),
  issued_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',issued_at) IS issued_at),
  lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',issued_at,'+15 minutes') IS lease_until)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_first_lease_guard
BEFORE INSERT ON serial_pilot_release_b_first_leases
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.rowid=NEW.rowid
   OR l.round_id=NEW.round_id OR l.job_id=NEW.job_id OR l.epoch_id=NEW.epoch_id OR l.lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_integrity)
 OR abs(unixepoch('now','subsec')-unixepoch(NEW.issued_at,'subsec'))>5
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
   JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
      AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state='ARMED' AND e.spreadsheet_id=b.spreadsheet_id
      AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
   JOIN continuous_normal_recovery_admissions n ON n.epoch_id=e.epoch_id AND n.spreadsheet_id=e.spreadsheet_id
      AND n.expense_id=e.target_key AND n.source_version=e.target_version
   JOIN expense_events source ON source.expense_id=b.expense_id AND source.version=b.source_version AND source.status='CONFIRMED'
      AND substr(source.transaction_date,1,7)=b.posting_month AND b.posting_month=strftime('%Y-%m','now','+7 hours')
   JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
      AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.status='PENDING'
      AND j.attempt_count=0 AND j.last_error IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   WHERE b.round_id=NEW.round_id AND b.job_id=NEW.job_id AND b.epoch_id=NEW.epoch_id
     AND b.worker_version=NEW.worker_version AND b.writer_digest=NEW.writer_digest AND b.owner_grant_digest=NEW.owner_grant_digest
     AND NEW.lease_token NOT IN (b.claim_token,b.origin_claim_token)
     AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
       AND f.job_key IN ('EXPENSE:'||b.expense_id||':1','EXPENSE:'||b.expense_id||':2')))
BEGIN SELECT RAISE(ABORT,'release B first lease unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_first_lease_apply
AFTER INSERT ON serial_pilot_release_b_first_leases
BEGIN
  UPDATE sync_jobs SET status='PROCESSING',attempt_count=1,last_error=NULL,updated_at=NEW.issued_at,
    next_attempt_at=NULL,lease_token=NEW.lease_token,lease_until=NEW.lease_until
    WHERE job_id=NEW.job_id AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B first lease unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_first_lease_no_update
BEFORE UPDATE ON serial_pilot_release_b_first_leases
BEGIN SELECT RAISE(ABORT,'release B first lease immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_first_lease_no_delete
BEFORE DELETE ON serial_pilot_release_b_first_leases
BEGIN SELECT RAISE(ABORT,'release B first lease retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_job_update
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
BEGIN
  -- An ordinary acquisition or stale-lease takeover loses the CAS without
  -- spending an attempt. Other state changes are errors, including recovery.
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_job_delete
BEFORE DELETE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE job_id=OLD.job_id)
BEGIN SELECT RAISE(ABORT,'release B job retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_job_insert
BEFORE INSERT ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN sync_jobs s ON s.job_id=b.job_id
  WHERE s.rowid=NEW.rowid OR b.job_id=NEW.job_id
    OR (NEW.entity_type='EXPENSE' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version))
BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE claim_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
   WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id OR c.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

-- Until a provider-stage fence exists, even a scoped first lease cannot admit
-- a provider operation, acknowledge a stage or spend the epoch.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE epoch_id=NEW.epoch_id OR claim_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW')))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_epoch_replace
BEFORE INSERT ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id
  WHERE e.rowid=NEW.rowid OR e.epoch_id=NEW.epoch_id
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW')))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_integrity AS
SELECT verified FROM serial_pilot_release_round_retirement_integrity
WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='serial_pilot_round_fence_activation')
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'serial_pilot_release_b_reservation_guard','serial_pilot_release_b_reservation_apply',
    'serial_pilot_release_b_reservation_no_update','serial_pilot_release_b_reservation_no_delete',
    'serial_pilot_release_b_close_fence','serial_pilot_release_b_retire_fence',
    'serial_pilot_release_b_first_lease_guard','serial_pilot_release_b_first_lease_apply',
    'serial_pilot_release_b_first_lease_no_update','serial_pilot_release_b_first_lease_no_delete',
    'serial_pilot_release_b_job_update','serial_pilot_release_b_job_delete','serial_pilot_release_b_job_insert',
    'serial_pilot_release_b_claim_update','serial_pilot_release_b_claim_delete','serial_pilot_release_b_claim_replace',
    'serial_pilot_release_b_provider_fence','serial_pilot_release_b_epoch_update','serial_pilot_release_b_epoch_replace',
    'continuous_normal_recovery_insert','continuous_normal_recovery_no_update','continuous_normal_recovery_no_delete'
  ))=22;
