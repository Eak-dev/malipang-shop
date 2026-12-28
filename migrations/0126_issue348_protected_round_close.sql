-- A protected operator authorizes one exact mixed close. The Worker still
-- checks the live member evidence and recomputes the approved result digest.
CREATE TABLE IF NOT EXISTS serial_pilot_release_round_close_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_rounds(round_id),
  spreadsheet_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
  result_digest TEXT NOT NULL CHECK(length(result_digest)=64 AND result_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at)
) STRICT;

CREATE INDEX IF NOT EXISTS serial_pilot_release_round_close_grants_round
ON serial_pilot_release_round_close_grants(round_id);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_close_grant_insert
BEFORE INSERT ON serial_pilot_release_round_close_grants
WHEN NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_round_close_grants g
    WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest OR
      (g.round_id=NEW.round_id AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_ready m
    WHERE m.round_id=NEW.round_id AND m.spreadsheet_id=NEW.spreadsheet_id AND m.fingerprint=NEW.fingerprint)
BEGIN SELECT RAISE(ABORT,'release round close grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_close_grant_no_update
BEFORE UPDATE ON serial_pilot_release_round_close_grants
BEGIN SELECT RAISE(ABORT,'release round close grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_close_grant_no_delete
BEFORE DELETE ON serial_pilot_release_round_close_grants
BEGIN SELECT RAISE(ABORT,'release round close grant retained'); END;
