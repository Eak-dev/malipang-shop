-- Authorize one DAILY send on the exact protected B adoption. The spend
-- remains distinct from evidence that Google received or applied the request.
CREATE TABLE IF NOT EXISTS issue348_b_daily_dispatch_approvals (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES issue348_b_adoption_approval_uses(round_id),
  adoption_grant_digest TEXT NOT NULL REFERENCES issue348_b_adoption_approvals(grant_digest),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_b_adoptions(lease_token),
  spreadsheet_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at)
) STRICT;

CREATE INDEX IF NOT EXISTS issue348_b_daily_dispatch_approvals_round ON issue348_b_daily_dispatch_approvals(round_id);

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_insert
BEFORE INSERT ON issue348_b_daily_dispatch_approvals
WHEN NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')
  OR EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approvals a
    WHERE a.rowid=NEW.rowid OR a.grant_digest=NEW.grant_digest
      OR (a.round_id=NEW.round_id AND a.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adopted_daily_scope b
    JOIN serial_pilot_release_b_reservations r ON r.round_id=b.round_id
    JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=b.lease_token
    JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=r.owner_grant_digest AND g.revoked_at IS NULL
    JOIN issue348_b_adoption_approval_uses used ON used.round_id=b.round_id AND used.lease_token=b.lease_token
    WHERE b.round_id=NEW.round_id AND b.spreadsheet_id=NEW.spreadsheet_id AND r.job_id=NEW.job_id
      AND b.worker_version=NEW.worker_version AND b.lease_token=NEW.lease_token AND used.grant_digest=NEW.adoption_grant_digest
      AND NEW.expires_at<=g.expires_at AND NEW.expires_at<=l.lease_until)
BEGIN
  SELECT RAISE(ABORT,'B DAILY dispatch approval invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_no_update
BEFORE UPDATE ON issue348_b_daily_dispatch_approvals
BEGIN SELECT RAISE(ABORT,'B DAILY dispatch approval retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_no_delete
BEFORE DELETE ON issue348_b_daily_dispatch_approvals
BEGIN SELECT RAISE(ABORT,'B DAILY dispatch approval retained'); END;

CREATE TABLE IF NOT EXISTS issue348_b_daily_dispatch_approval_uses (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_dispatches(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES issue348_b_daily_dispatch_approvals(grant_digest),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*')
) STRICT;

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_use_insert
BEFORE INSERT ON issue348_b_daily_dispatch_approval_uses
WHEN EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_uses
  WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR grant_digest=NEW.grant_digest OR dispatch_token=NEW.dispatch_token)
  OR NOT EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approvals approval
    JOIN serial_pilot_release_b_daily_dispatches d ON d.round_id=approval.round_id AND d.lease_token=approval.lease_token
    JOIN serial_pilot_release_b_adopted_daily_scope b ON b.round_id=d.round_id AND b.lease_token=d.lease_token
      AND b.spreadsheet_id=approval.spreadsheet_id AND b.worker_version=approval.worker_version
    JOIN serial_pilot_release_b_reservations r ON r.round_id=b.round_id AND r.job_id=approval.job_id
    JOIN issue348_b_adoption_approval_uses u ON u.round_id=approval.round_id AND u.lease_token=approval.lease_token
      AND u.grant_digest=approval.adoption_grant_digest
    WHERE approval.round_id=NEW.round_id AND approval.grant_digest=NEW.grant_digest
      AND d.dispatch_token=NEW.dispatch_token AND d.request_digest=NEW.request_digest
      AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN
  SELECT RAISE(ABORT,'B DAILY dispatch approval use invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_use_no_update
BEFORE UPDATE ON issue348_b_daily_dispatch_approval_uses
BEGIN SELECT RAISE(ABORT,'B DAILY dispatch approval use retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_b_daily_dispatch_approval_use_no_delete
BEFORE DELETE ON issue348_b_daily_dispatch_approval_uses
BEGIN SELECT RAISE(ABORT,'B DAILY dispatch approval use retained'); END;

CREATE VIEW IF NOT EXISTS issue348_b_daily_dispatch_approval_integrity AS
SELECT 1 AS ok
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger'
  AND ((tbl_name='issue348_b_daily_dispatch_approvals' AND name IN ('issue348_b_daily_dispatch_approval_insert',
    'issue348_b_daily_dispatch_approval_no_update','issue348_b_daily_dispatch_approval_no_delete'))
  OR (tbl_name='issue348_b_daily_dispatch_approval_uses' AND name IN ('issue348_b_daily_dispatch_approval_use_insert',
    'issue348_b_daily_dispatch_approval_use_no_update','issue348_b_daily_dispatch_approval_use_no_delete'))))=6;
