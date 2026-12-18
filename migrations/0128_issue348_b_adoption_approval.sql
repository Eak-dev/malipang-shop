-- A Production B reservation grant does not by itself start the first lease.
CREATE TABLE IF NOT EXISTS issue348_b_adoption_approvals (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_reservations(round_id),
  reservation_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  spreadsheet_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at)
) STRICT;

CREATE INDEX IF NOT EXISTS issue348_b_adoption_approvals_round ON issue348_b_adoption_approvals(round_id);

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_insert
BEFORE INSERT ON issue348_b_adoption_approvals
WHEN NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')
  OR EXISTS(SELECT 1 FROM issue348_b_adoption_approvals a WHERE a.rowid=NEW.rowid OR a.grant_digest=NEW.grant_digest
    OR (a.round_id=NEW.round_id AND a.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_b_adoptions WHERE round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
    JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.revoked_at IS NULL
    WHERE b.round_id=NEW.round_id AND b.owner_grant_digest=NEW.reservation_grant_digest
      AND b.spreadsheet_id=NEW.spreadsheet_id AND b.job_id=NEW.job_id AND b.worker_version=NEW.worker_version
      AND NEW.expires_at<=g.expires_at)
BEGIN
  SELECT RAISE(ABORT,'B adoption approval invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_no_update
BEFORE UPDATE ON issue348_b_adoption_approvals
BEGIN
  SELECT RAISE(ABORT,'B adoption approval retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_no_delete
BEFORE DELETE ON issue348_b_adoption_approvals
BEGIN
  SELECT RAISE(ABORT,'B adoption approval retained');
END;

-- A retained adoption report must identify the exact approval and lease.
CREATE TABLE IF NOT EXISTS issue348_b_adoption_approval_uses (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_adoptions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES issue348_b_adoption_approvals(grant_digest),
  lease_token TEXT NOT NULL UNIQUE
) STRICT;

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_use_insert
BEFORE INSERT ON issue348_b_adoption_approval_uses
WHEN EXISTS(SELECT 1 FROM issue348_b_adoption_approval_uses
  WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR grant_digest=NEW.grant_digest OR lease_token=NEW.lease_token)
  OR NOT EXISTS(SELECT 1 FROM issue348_b_adoption_approvals approval
    JOIN serial_pilot_release_b_adoptions a ON a.round_id=approval.round_id AND a.lease_token=NEW.lease_token
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.owner_grant_digest=approval.reservation_grant_digest
      AND b.spreadsheet_id=approval.spreadsheet_id AND b.job_id=approval.job_id AND b.worker_version=approval.worker_version
    JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.revoked_at IS NULL
    WHERE approval.round_id=NEW.round_id AND approval.grant_digest=NEW.grant_digest
      AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND approval.expires_at<=g.expires_at)
BEGIN
  SELECT RAISE(ABORT,'B adoption approval use invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_use_no_update
BEFORE UPDATE ON issue348_b_adoption_approval_uses
BEGIN
  SELECT RAISE(ABORT,'B adoption approval use retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_b_adoption_approval_use_no_delete
BEFORE DELETE ON issue348_b_adoption_approval_uses
BEGIN
  SELECT RAISE(ABORT,'B adoption approval use retained');
END;

CREATE VIEW IF NOT EXISTS issue348_b_adoption_approval_integrity AS
SELECT 1 AS ok
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger'
  AND ((tbl_name='issue348_b_adoption_approvals' AND name IN ('issue348_b_adoption_approval_insert',
    'issue348_b_adoption_approval_no_update','issue348_b_adoption_approval_no_delete'))
  OR (tbl_name='issue348_b_adoption_approval_uses' AND name IN ('issue348_b_adoption_approval_use_insert',
    'issue348_b_adoption_approval_use_no_update','issue348_b_adoption_approval_use_no_delete'))))=6;
