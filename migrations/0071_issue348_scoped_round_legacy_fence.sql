-- The legacy one-shot writes its audit before changing the original claim.
-- Reject that exact audit inside the same D1 transaction, even from an older Worker.
-- Match the original claim and job because unrelated source changes can refresh the audit fingerprint.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_open_legacy_root_fence
BEFORE INSERT ON admin_audit
WHEN NEW.action='ISSUE296_PAUSED_NOTICE_HANDOVER'
 AND EXISTS(
   SELECT 1 FROM serial_pilot_release_round_open_receipts o
   JOIN serial_pilot_release_round_scopes s ON s.round_id=o.round_id AND s.spreadsheet_id=o.spreadsheet_id
   JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state='OPEN'
   WHERE NEW.id='issue296:parked:'||o.incident_token
     AND CASE WHEN json_valid(NEW.before_json) THEN
       json_extract(NEW.before_json,'$.book')=s.spreadsheet_id
       AND json_extract(NEW.before_json,'$.oldToken')=o.incident_token
       AND json_extract(NEW.before_json,'$.job')=o.incident_job_id
     END
 )
BEGIN SELECT RAISE(ABORT,'release round owns original claim'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_open_fenced AS
SELECT verified FROM serial_pilot_release_round_open_integrity
WHERE EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='admin_audit'
  AND name='serial_pilot_release_open_legacy_root_fence');
