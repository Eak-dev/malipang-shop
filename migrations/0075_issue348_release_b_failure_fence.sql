-- Old and current consumers share failed_jobs. Admission and failure
-- bookkeeping must exclude each other in D1, even for an older delivery trace.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_protected_failures AS
SELECT 'malipang-jobs' AS queue_name, 'EXPENSE:'||b.expense_id||':'||b.source_version AS job_key
FROM serial_pilot_release_b_reservations b
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=b.round_id AND r.state='CLOSED');

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_failure_insert
BEFORE INSERT ON failed_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_protected_failures b
  WHERE (NEW.queue_name=b.queue_name AND NEW.job_key=b.job_key)
     OR EXISTS(SELECT 1 FROM failed_jobs f WHERE f.id=NEW.id AND f.queue_name=b.queue_name AND f.job_key=b.job_key))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_FAILURE_FENCED'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_failure_update
BEFORE UPDATE ON failed_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_protected_failures b
  WHERE (OLD.queue_name=b.queue_name AND OLD.job_key=b.job_key)
     OR (NEW.queue_name=b.queue_name AND NEW.job_key=b.job_key)
     OR EXISTS(SELECT 1 FROM failed_jobs f WHERE f.id=NEW.id AND f.queue_name=b.queue_name AND f.job_key=b.job_key))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_FAILURE_FENCED'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_failure_delete
BEFORE DELETE ON failed_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_protected_failures b
  WHERE OLD.queue_name=b.queue_name AND OLD.job_key=b.job_key)
BEGIN SELECT RAISE(ABORT,'RELEASE_B_FAILURE_FENCED'); END;

-- Keep ordinary queue hints on the existing outbox write. An older or
-- reconfigured Worker must distinguish the exact scoped job from an ordinary
-- duplicate even when it skipped the optional pre-dispatch lookup.
DROP TRIGGER IF EXISTS serial_pilot_release_b_job_insert;
CREATE TRIGGER serial_pilot_release_b_job_insert
BEFORE INSERT ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.job_id=NEW.job_id
     OR (NEW.entity_type='EXPENSE' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version)
     OR EXISTS(SELECT 1 FROM sync_jobs s WHERE s.job_id=b.job_id AND s.rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

DROP VIEW IF EXISTS serial_pilot_release_b_queue_integrity;
CREATE VIEW serial_pilot_release_b_queue_integrity AS
SELECT verified FROM serial_pilot_release_b_grant_integrity
WHERE EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='serial_pilot_release_b_protected_failures')
  AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='sync_jobs'
    AND name='serial_pilot_release_b_job_insert' AND instr(sql,'RELEASE_B_QUEUE_FENCED')>0)
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='failed_jobs' AND name IN (
    'serial_pilot_release_b_failure_insert','serial_pilot_release_b_failure_update',
    'serial_pilot_release_b_failure_delete'))=3;
