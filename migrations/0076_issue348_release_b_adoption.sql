-- Record the inherited pause and acquire the first lease together. This
-- creates neither a provider dispatch permit nor a queue entry point.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_adoptions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_reservations(round_id),
  lease_token TEXT NOT NULL UNIQUE,
  pause_style_digest TEXT NOT NULL CHECK(length(pause_style_digest)=64 AND pause_style_digest NOT GLOB '*[^a-f0-9]*'),
  pacing_admitted_ms INTEGER NOT NULL CHECK(pacing_admitted_ms>0),
  adopted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',adopted_at) IS adopted_at)
) STRICT;

-- The existing first-lease triggers recheck the exact live grant, original
-- month and revision inside the same statement. This predicate additionally
-- prevents adopting an earlier bare lease, intent or journal.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_unadopted AS
SELECT b.round_id,b.spreadsheet_id,b.expense_id,b.source_version,b.claim_token,b.epoch_id,b.notice_style_digest
FROM serial_pilot_release_b_reservations b
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adoptions a WHERE a.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE'
    AND (p.entity_id=b.expense_id OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=b.expense_id OR substr(w.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m
    WHERE m.operation_token=b.claim_token OR (m.spreadsheet_id=b.spreadsheet_id AND m.entity_id=b.expense_id))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i
    WHERE i.entity_key=b.expense_id OR substr(i.entity_key,1,length(b.expense_id)+1)=b.expense_id||'|');

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_guard
BEFORE INSERT ON serial_pilot_release_b_adoptions
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_adoptions WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)
 OR abs(unixepoch(NEW.adopted_at,'subsec')*1000-NEW.pacing_admitted_ms)>5000
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_unadopted b
   JOIN stable_sheet_pacing p ON p.spreadsheet_id=b.spreadsheet_id AND p.last_admission_ms=NEW.pacing_admitted_ms
      AND p.window_minute=NEW.pacing_admitted_ms/60000 AND p.reserved_units>=52 AND p.total_admissions>0
   WHERE b.round_id=NEW.round_id AND b.notice_style_digest=NEW.pause_style_digest)
BEGIN SELECT RAISE(ABORT,'release B adoption unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_apply
AFTER INSERT ON serial_pilot_release_b_adoptions
BEGIN
  INSERT INTO serial_pilot_release_b_first_leases(round_id,job_id,epoch_id,stage,worker_version,writer_digest,
    owner_grant_digest,lease_token,issued_at,lease_until)
    SELECT round_id,job_id,epoch_id,'DAILY',worker_version,writer_digest,owner_grant_digest,
      NEW.lease_token,NEW.adopted_at,strftime('%Y-%m-%dT%H:%M:%fZ',NEW.adopted_at,'+15 minutes')
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B adoption lease unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT claim_token,epoch_id,'ADMITTED',NEW.adopted_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B adoption operation unapplied') END;
  UPDATE stable_workbook_claims SET notice_stamp=b.origin_notice_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.adopted_at
    FROM serial_pilot_release_b_reservations b WHERE b.round_id=NEW.round_id
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=b.claim_token
      AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED'
      AND stable_workbook_claims.notice_stamp IS NULL AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B adoption notice unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_no_update
BEFORE UPDATE ON serial_pilot_release_b_adoptions
BEGIN SELECT RAISE(ABORT,'release B adoption immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_no_delete
BEFORE DELETE ON serial_pilot_release_b_adoptions
BEGIN SELECT RAISE(ABORT,'release B adoption retained'); END;

-- Each exception is only available in the receipt's insertion. Its input
-- claim has a blank notice, and the apply trigger consumes that state.
DROP TRIGGER IF EXISTS serial_pilot_release_b_provider_fence;
CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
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
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_claim_update;
CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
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
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

-- Admission proves adoption only. The future provider-stage migration must
-- introduce its own dispatch gate before a scoped journal can be reserved.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type='EXPENSE' AND NEW.source_version=b.source_version
    AND (NEW.entity_id=b.expense_id OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.claim_token IN (OLD.operation_token,NEW.operation_token) OR b.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_adoption_integrity AS
SELECT verified FROM serial_pilot_release_b_queue_integrity
WHERE EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='serial_pilot_release_b_unadopted')
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'serial_pilot_release_b_adoption_guard','serial_pilot_release_b_adoption_apply','serial_pilot_release_b_adoption_no_update',
    'serial_pilot_release_b_adoption_no_delete','serial_pilot_release_b_adoption_no_projection',
    'serial_pilot_release_b_adoption_no_operation_update'))=6;
