-- #348 Production approval to open a scoped release round. An empty table
-- authorizes nothing. A dedicated protected operator inserts the record; the
-- Worker only reads it, in the same batch that creates the round.
CREATE TABLE IF NOT EXISTS issue348_round_open_approvals (
    grant_digest TEXT PRIMARY KEY CHECK (length(grant_digest)=64 AND grant_digest NOT GLOB '*[^0-9a-f]*'),
    round_id TEXT NOT NULL CHECK (length(round_id)=36),
    spreadsheet_id TEXT NOT NULL CHECK (length(spreadsheet_id)>0),
    fingerprint TEXT NOT NULL CHECK (length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
    preimage_digest TEXT NOT NULL CHECK (length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^0-9a-f]*'),
    source_revision INTEGER NOT NULL CHECK (source_revision>=0),
    jobs_sha256 TEXT NOT NULL CHECK (length(jobs_sha256)=64 AND jobs_sha256 NOT GLOB '*[^0-9a-f]*'),
    worker_version TEXT NOT NULL CHECK (length(worker_version)=36),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at)
) STRICT;

CREATE INDEX IF NOT EXISTS issue348_round_open_approvals_round
ON issue348_round_open_approvals(round_id);

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_insert
BEFORE INSERT ON issue348_round_open_approvals
WHEN NEW.revoked_at IS NOT NULL
  OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')
  OR EXISTS (SELECT 1 FROM issue348_round_open_approvals
      WHERE rowid=NEW.rowid OR grant_digest=NEW.grant_digest OR (
        round_id=NEW.round_id AND revoked_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR EXISTS (SELECT 1 FROM serial_pilot_release_round_open_receipts WHERE round_id=NEW.round_id)
BEGIN
    SELECT RAISE(ABORT, 'round open approval invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_revoke
BEFORE UPDATE ON issue348_round_open_approvals
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR json_array(OLD.rowid,OLD.grant_digest,OLD.round_id,OLD.spreadsheet_id,OLD.fingerprint,OLD.preimage_digest,
       OLD.source_revision,OLD.jobs_sha256,OLD.worker_version,OLD.expires_at)
     IS NOT json_array(NEW.rowid,NEW.grant_digest,NEW.round_id,NEW.spreadsheet_id,NEW.fingerprint,NEW.preimage_digest,
       NEW.source_revision,NEW.jobs_sha256,NEW.worker_version,NEW.expires_at)
BEGIN
    SELECT RAISE(ABORT, 'round open approval retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_no_delete
BEFORE DELETE ON issue348_round_open_approvals
BEGIN
    SELECT RAISE(ABORT, 'round open approval retained');
END;


-- The mutation receipt identifies which immutable approval wrote the round,
-- including after expiry or approval replacement before a successful open.
CREATE TABLE IF NOT EXISTS issue348_round_open_approval_uses (
    round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_open_receipts(round_id),
    grant_digest TEXT NOT NULL UNIQUE REFERENCES issue348_round_open_approvals(grant_digest)
) STRICT;

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_use_insert
BEFORE INSERT ON issue348_round_open_approval_uses
WHEN EXISTS(SELECT 1 FROM issue348_round_open_approval_uses WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR grant_digest=NEW.grant_digest)
  OR NOT EXISTS(SELECT 1 FROM issue348_round_open_approvals g
    JOIN serial_pilot_release_round_open_receipts o ON o.round_id=g.round_id AND o.spreadsheet_id=g.spreadsheet_id
      AND o.preimage_digest=g.preimage_digest AND o.opened_by_version=g.worker_version
    JOIN serial_pilot_release_round_scopes s ON s.round_id=g.round_id AND s.spreadsheet_id=g.spreadsheet_id
      AND s.fingerprint=g.fingerprint AND s.source_revision=g.source_revision
    JOIN serial_pilot_rounds r ON r.round_id=g.round_id AND r.state='PREPARING'
    WHERE g.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN
    SELECT RAISE(ABORT, 'round open approval use invalid');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_use_no_update
BEFORE UPDATE ON issue348_round_open_approval_uses
BEGIN
    SELECT RAISE(ABORT, 'round open approval use retained');
END;

CREATE TRIGGER IF NOT EXISTS issue348_round_open_approval_use_no_delete
BEFORE DELETE ON issue348_round_open_approval_uses
BEGIN
    SELECT RAISE(ABORT, 'round open approval use retained');
END;

CREATE VIEW IF NOT EXISTS issue348_round_open_approval_integrity AS
SELECT 1 AS ok
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger'
  AND ((tbl_name='issue348_round_open_approvals' AND name IN ('issue348_round_open_approval_insert',
    'issue348_round_open_approval_revoke','issue348_round_open_approval_no_delete'))
  OR (tbl_name='issue348_round_open_approval_uses' AND name IN ('issue348_round_open_approval_use_insert',
    'issue348_round_open_approval_use_no_update','issue348_round_open_approval_use_no_delete'))))=6;
