-- Admit the first RAW cursor from the immutable DAILY READY chain.
-- Admission neither attaches a new PAUSE nor authorizes a Sheets mutation.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_daily_ready_results(round_id),
  job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_admissions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index=0),
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  pacing_limit INTEGER NOT NULL CHECK(pacing_limit BETWEEN 52 AND 60),
  admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at) IS admitted_at),
  lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at,'+15 minutes') IS lease_until)
) STRICT;

-- This remains readable after 0081's live scope and the old claim advance.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_predecessor AS
SELECT i.*,r.observation_digest AS ready_digest,r.verified_at AS ready_verified_at,
       a.ready_status,a.ready_stamp,adopted.adopted_at
FROM serial_pilot_release_b_daily_proof_intents i
JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token
  AND i.projection_state='VERIFIED' AND i.projection_updated_at=p.verified_at
JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=i.spreadsheet_id AND image.entity_type='EXPENSE'
  AND image.entity_id=i.expense_id AND image.projection='DAILY' AND image.sheet_id=i.daily_sheet_id
  AND image.sheet_name=i.daily_sheet_name AND image.source_version=i.source_version AND image.source_digest=i.source_digest
  AND image.preimage_width=i.before_columns AND image.preimage_digest=p.preimage_digest AND image.created_at=p.verified_at
JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=i.round_id AND r.next_stage='EXPENSE_RAW'
  AND r.verified_at>=p.verified_at
JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_daily_ready_spends spend ON spend.round_id=r.round_id AND spend.dispatch_token=r.dispatch_token
  AND spend.attempt_token=a.attempt_token AND spend.request_digest=a.request_digest AND spend.started_at<=r.verified_at
JOIN serial_pilot_release_b_daily_ready_grants original ON original.round_id=r.round_id AND original.grant_digest=a.grant_digest
  AND original.mode='DISPATCH' AND original.proof_digest=p.proof_digest AND original.owner_grant_digest=i.owner_grant_digest
JOIN serial_pilot_release_b_daily_ready_grants observer ON observer.round_id=r.round_id AND observer.grant_digest=r.observation_grant_digest
  AND observer.proof_digest=p.proof_digest AND observer.owner_grant_digest=i.owner_grant_digest
  AND (observer.grant_digest=original.grant_digest OR (observer.mode='OBSERVE' AND observer.attempt_token=a.attempt_token))
JOIN serial_pilot_release_b_adoptions adopted ON adopted.round_id=i.round_id AND adopted.lease_token=i.lease_token
JOIN stable_recovery_operations previous ON previous.epoch_id=i.epoch_id AND previous.operation_token=i.claim_token
  AND previous.admitted_at=adopted.adopted_at AND previous.state='VERIFIED' AND previous.verified_at=r.verified_at
JOIN serial_pilot_round_items member ON member.round_id=i.round_id AND member.ordinal=0 AND member.job_id=i.job_id;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_scope AS
SELECT p.*,g.grant_digest,g.worker_version AS raw_worker,g.reader_digest AS raw_reader,g.external_fence_digest AS raw_fence
FROM serial_pilot_release_b_raw_predecessor p
JOIN serial_pilot_release_b_raw_grants g ON g.round_id=p.round_id AND g.job_id=p.job_id AND g.ready_digest=p.ready_digest
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.spreadsheet_id=p.spreadsheet_id
  AND scope.fingerprint=p.incident_fingerprint AND scope.source_revision=p.source_revision
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state='ACTIVE'
JOIN expense_events x ON x.expense_id=p.expense_id AND x.version=1 AND x.status='CONFIRMED'
  AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cd ON cd.spreadsheet_id=p.spreadsheet_id AND cd.state='ACTIVE'
  AND cd.legacy_sheet_id=p.notice_sheet_id AND cd.legacy_sheet_name=p.notice_sheet_name
  AND cd.continuous_sheet_id=p.daily_sheet_id AND cd.continuous_sheet_name=p.daily_sheet_name
  AND cd.raw_sheet_id=p.raw_sheet_id AND cd.raw_sheet_name=p.raw_sheet_name
  AND cd.detail_sheet_id=p.detail_sheet_id AND cd.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.state='ARMED'
  AND e.target_type='EXPENSE' AND e.target_key=p.expense_id AND e.target_version=p.source_version
JOIN continuous_normal_recovery_admissions n ON n.epoch_id=e.epoch_id AND n.spreadsheet_id=e.spreadsheet_id
  AND n.expense_id=e.target_key AND n.source_version=e.target_version
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (SELECT count(*) FROM serial_pilot_release_b_raw_grants active WHERE active.round_id=p.round_id
    AND active.revoked_at IS NULL AND active.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND active.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))=1
  AND p.source_version=1 AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations c WHERE c.round_id=p.round_id)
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
    (w.operation_token=p.claim_token OR (w.entity_type='EXPENSE' AND
      (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>p.marker_rowid
    AND (m.operation_token=p.claim_token OR m.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>p.evidence_rowid
    AND (w.operation_token=p.claim_token OR w.entity_id=p.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.claim_token
    OR w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.claim_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs w WHERE w.epoch_id=p.epoch_id OR w.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches w WHERE w.expense_id=p.expense_id)
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_pending AS
SELECT p.* FROM serial_pilot_release_b_raw_scope p
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id
  AND j.entity_version=p.source_version AND j.trace_id=p.trace_id AND j.status='PENDING' AND j.attempt_count=1
  AND j.last_error='ISSUE348_RELEASE_B_RAW_READY' AND j.updated_at=p.ready_verified_at AND j.next_attempt_at IS NULL
  AND j.lease_token IS NULL AND j.lease_until IS NULL
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.updated_at=p.adopted_at AND c.notice_stamp=p.origin_notice_stamp AND c.notice_identity=p.origin_notice_identity
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.epoch_id AND o.state='ADMITTED')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING');

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_grant_insert
BEFORE INSERT ON serial_pilot_release_b_raw_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_predecessor p WHERE p.round_id=NEW.round_id
   AND p.job_id=NEW.job_id AND p.ready_digest=NEW.ready_digest AND p.ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,'release B RAW grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.job_id<>NEW.job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B RAW grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_grants
BEGIN SELECT RAISE(ABORT,'release B RAW grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_admission_guard
BEFORE INSERT ON serial_pilot_release_b_raw_admissions
WHEN NEW.admitted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.operation_token IN (NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_integrity)
 OR (SELECT count(*) FROM serial_pilot_release_b_raw_grants g WHERE g.round_id=NEW.round_id
   AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
   AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))<>1
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pending p WHERE p.round_id=NEW.round_id
   AND p.grant_digest=NEW.grant_digest AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token)
   AND p.origin_claim_token NOT IN (NEW.operation_token,NEW.lease_token))
BEGIN SELECT RAISE(ABORT,'release B RAW admission unverified'); END;

-- Canonical workbook pacing: 52 units per new operation and a 75-second gap.
-- Keep comments outside the trigger because Wrangler strips them before SQLite stores the definition.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_admission_apply
AFTER INSERT ON serial_pilot_release_b_raw_admissions
BEGIN
  UPDATE stable_sheet_pacing
    SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
        reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
        last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER),
        total_admissions=total_admissions+1
    WHERE spreadsheet_id=(SELECT spreadsheet_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
      AND CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER)-last_admission_ms>=75000
      AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW pacing unapplied') END;
  UPDATE sync_jobs SET status='PROCESSING',attempt_count=2,last_error=NULL,next_attempt_at=NULL,
    lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    WHERE job_id=(SELECT job_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
      AND status='PENDING' AND attempt_count=1 AND last_error='ISSUE348_RELEASE_B_RAW_READY'
      AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW lease unapplied') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_b_reservations b WHERE b.round_id=NEW.round_id
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=b.claim_token
      AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED'
      AND stable_workbook_claims.notice_stamp=b.origin_notice_stamp AND stable_workbook_claims.notice_identity=b.origin_notice_identity;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW claim unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,b.epoch_id,'ADMITTED',NEW.admitted_at FROM serial_pilot_release_b_reservations b
    WHERE b.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B RAW operation unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_admission_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_admissions
BEGIN SELECT RAISE(ABORT,'release B RAW admission immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_admission_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_admissions
BEGIN SELECT RAISE(ABORT,'release B RAW admission immutable'); END;

-- Exact in-transaction exceptions to the older fences.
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
BEGIN
  -- An ordinary acquisition or stale-lease takeover loses the CAS without
  -- spending an attempt. Other state changes are errors, including recovery.
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_claim_update;
CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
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
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_provider_fence;
CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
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
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release B RAW claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
  WHERE b.spreadsheet_id=NEW.spreadsheet_id OR a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token))
BEGIN SELECT RAISE(ABORT,'release B RAW claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B RAW provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B RAW provider marker fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,'release B RAW publication fenced'); END;

-- The apply definition is checked byte for byte. In particular a same-name
-- AFTER INSERT with no side effects must not satisfy the authority check.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_integrity AS
WITH guards(name,subject) AS (VALUES
  ('serial_pilot_release_b_raw_grant_insert','serial_pilot_release_b_raw_grants'),
  ('serial_pilot_release_b_raw_grant_update','serial_pilot_release_b_raw_grants'),
  ('serial_pilot_release_b_raw_grant_no_delete','serial_pilot_release_b_raw_grants'),
  ('serial_pilot_release_b_raw_admission_guard','serial_pilot_release_b_raw_admissions'),
  ('serial_pilot_release_b_raw_admission_no_update','serial_pilot_release_b_raw_admissions'),
  ('serial_pilot_release_b_raw_admission_no_delete','serial_pilot_release_b_raw_admissions'),
  ('serial_pilot_release_b_raw_claim_delete','stable_workbook_claims'),
  ('serial_pilot_release_b_raw_claim_replace','stable_workbook_claims'),
  ('serial_pilot_release_b_raw_no_projection','stable_projection_writes'),
  ('serial_pilot_release_b_raw_no_marker','atomic_daily_marker_reservations'),
  ('serial_pilot_release_b_raw_no_publication','continuous_publication_intents')
), transitions(name,subject) AS (VALUES
  ('serial_pilot_release_b_job_update','sync_jobs'),
  ('serial_pilot_release_b_claim_update','stable_workbook_claims'),
  ('serial_pilot_release_b_provider_fence','stable_recovery_operations')
)
SELECT verified FROM serial_pilot_release_b_daily_ready_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='view' AND name IN (
  'serial_pilot_release_b_raw_predecessor','serial_pilot_release_b_raw_scope','serial_pilot_release_b_raw_pending'))=3
 AND NOT EXISTS(SELECT 1 FROM guards g WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=g.name AND s.tbl_name=g.subject))
 AND NOT EXISTS(SELECT 1 FROM transitions t WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=t.name AND s.tbl_name=t.subject AND instr(s.sql,'serial_pilot_release_b_raw_admissions')>0))
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='serial_pilot_release_b_raw_admissions'
   AND name='serial_pilot_release_b_raw_admission_apply' AND sql='CREATE TRIGGER serial_pilot_release_b_raw_admission_apply
AFTER INSERT ON serial_pilot_release_b_raw_admissions
BEGIN
  UPDATE stable_sheet_pacing
    SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
        reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
        last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),
        total_admissions=total_admissions+1
    WHERE spreadsheet_id=(SELECT spreadsheet_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
      AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-last_admission_ms>=75000
      AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW pacing unapplied'') END;
  UPDATE sync_jobs SET status=''PROCESSING'',attempt_count=2,last_error=NULL,next_attempt_at=NULL,
    lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    WHERE job_id=(SELECT job_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
      AND status=''PENDING'' AND attempt_count=1 AND last_error=''ISSUE348_RELEASE_B_RAW_READY''
      AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_b_reservations b WHERE b.round_id=NEW.round_id
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=b.claim_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.notice_stamp=b.origin_notice_stamp AND stable_workbook_claims.notice_identity=b.origin_notice_identity;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW claim unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,b.epoch_id,''ADMITTED'',NEW.admitted_at FROM serial_pilot_release_b_reservations b
    WHERE b.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B RAW operation unapplied'') END;
END');
