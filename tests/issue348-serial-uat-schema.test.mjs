import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { migrationFiles } from './helpers/migration-files.mjs';

const migration = new URL('../migrations-uat/0001_issue348_serial_uat_round_identity.sql', import.meta.url);
const bindingMigration = new URL('../migrations-uat/0002_issue348_serial_uat_binding_guard.sql', import.meta.url);
const originApprovalMigration = new URL('../migrations-uat/0003_issue348_uat_origin_approval.sql', import.meta.url);
const checkScript = fileURLToPath(new URL('../scripts/issue348-serial-uat-schema.mjs', import.meta.url));
const runKey = 'a'.repeat(64);
const otherKey = 'b'.repeat(64);
const scope = 'c'.repeat(64);
const round = '45e87d77-67d8-4ed6-93fb-1ef6d36ea488';
const otherRound = '4540fc4a-072f-447e-949e-ab08d58d99e0';

function withReleaseSchema(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  for (const { url } of migrationFiles({ draft: false })) db.exec(readFileSync(url, 'utf8'));
  return db;
}

function applyUatIdentity(db) {
  assert.ok(existsSync(migration), 'UAT needs its own immutable identity migration');
  db.exec(readFileSync(migration, 'utf8'));
}

test('UAT identity installs separately and preserves the existing row on reapply', t => {
  const db = withReleaseSchema(t);
  const identityTable = db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name = 'issue348_uat_round_identity'");
  assert.ok(readdirSync(new URL('../migrations/', import.meta.url)).every(name => !name.includes('issue348_serial_uat')));
  assert.equal(identityTable.get().count, 0);
  applyUatIdentity(db);
  db.prepare('INSERT INTO issue348_uat_round_identity VALUES (?, ?, ?)').run(runKey, scope, round);
  applyUatIdentity(db);
  assert.deepEqual(
    db.prepare('SELECT run_key, scope_sha256, round_id FROM issue348_uat_round_identity').all().map(row => ({ ...row })),
    [{ run_key: runKey, scope_sha256: scope, round_id: round }],
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('UAT identity rejects invalid identifiers, remaps, replacements and deletion', t => {
  const db = withReleaseSchema(t);
  applyUatIdentity(db);
  const insert = db.prepare('INSERT INTO issue348_uat_round_identity VALUES (?, ?, ?)');
  const replace = db.prepare('INSERT OR REPLACE INTO issue348_uat_round_identity VALUES (?, ?, ?)');
  assert.throws(() => insert.run('a'.repeat(63), scope, round), /CHECK constraint failed/);
  assert.throws(() => insert.run(runKey + '\0suffix', scope, round), /CHECK constraint failed/);
  assert.throws(() => insert.run(runKey, scope.toUpperCase(), round), /CHECK constraint failed/);
  assert.throws(() => insert.run(runKey, scope, '0'.repeat(36)), /CHECK constraint failed/);
  insert.run(runKey, scope, round);
  assert.throws(() => insert.run(runKey, otherKey, otherRound), /identity already exists/);
  assert.throws(() => replace.run(otherKey, scope, round), /identity already exists/);
  assert.throws(() => db.exec('UPDATE issue348_uat_round_identity SET scope_sha256 = run_key'), /identity is immutable/);
  assert.throws(() => db.exec('DELETE FROM issue348_uat_round_identity'), /identity is retained/);
  assert.equal(db.prepare('SELECT round_id FROM issue348_uat_round_identity').get().round_id, round);
});

test('UAT schema check validates the full order and closed barriers purely in memory', () => {
  assert.ok(existsSync(checkScript), 'UAT needs a local closed-barrier schema check');
  const invocation = spawnSync(process.execPath, [checkScript], { encoding: 'utf8' });
  assert.equal(invocation.status, 0, invocation.stderr);
  assert.deepEqual(JSON.parse(invocation.stdout), {
    releaseMigrations: migrationFiles({ draft: false }).length,
    draftMigrations: 12,
    uatMigrations: 4,
    closedBarriers: 17,
    integrity: 'ok',
    foreignKeyViolations: 0,
  });
  const extraArgument = spawnSync(process.execPath, [checkScript, '--remote'], { encoding: 'utf8' });
  assert.equal(extraArgument.status, 1);
  assert.match(extraArgument.stderr, /ISSUE348_UAT_SCHEMA_ARGUMENTS_UNSUPPORTED/);
});

test('UAT origin approvals freeze the binding, Worker version, writer and proof but allow one-way revocation', t => {
  const db = withReleaseSchema(t);
  db.exec(readFileSync(bindingMigration, 'utf8'));
  db.exec(readFileSync(originApprovalMigration, 'utf8'));
  db.prepare('INSERT INTO issue348_uat_binding_guard VALUES(1,?)').run(runKey);
  const sql = `INTO issue348_uat_origin_approvals(worker_version,binding_sha256,writer_sha256,isolation_evidence_sha256,expires_at)
    VALUES(?,?,?,?,?)`;
  const bind = (operation, args) => db.prepare(`${operation} ${sql}`).run(...args);
  const row = [round, runKey, otherKey, scope, '2026-12-01T00:00:00.000Z'];
  assert.throws(() => bind('INSERT', [round, otherKey, otherKey, scope, row[4]]), /approval invalid/);
  assert.throws(() => bind('INSERT', [round, runKey, otherKey, `${scope}\0suffix`, row[4]]), /CHECK constraint failed/);
  bind('INSERT', row);
  assert.throws(() => bind('INSERT OR REPLACE', row), /approval invalid/);
  assert.throws(() => db.exec("UPDATE issue348_uat_origin_approvals SET expires_at='2026-12-02T00:00:00.000Z'"), /approval retained/);
  db.exec("UPDATE issue348_uat_origin_approvals SET revoked_at='2026-11-30T00:00:00.000Z'");
  assert.throws(() => db.exec('UPDATE issue348_uat_origin_approvals SET revoked_at=NULL'), /approval retained/);
  assert.throws(() => db.exec('DELETE FROM issue348_uat_origin_approvals'), /approval retained/);
  assert.equal(db.prepare('SELECT revoked_at FROM issue348_uat_origin_approvals').get().revoked_at, '2026-11-30T00:00:00.000Z');
});

test('an approved UAT workbook binding can be provisioned once and never remapped', t => {
  const db = withReleaseSchema(t);
  db.exec(readFileSync(bindingMigration, 'utf8'));
  const insert = db.prepare('INSERT INTO issue348_uat_binding_guard VALUES (1, ?)');
  assert.throws(() => insert.run(scope + '\0suffix'), /CHECK constraint failed/);
  insert.run(scope);
  assert.throws(() => db.prepare('INSERT OR REPLACE INTO issue348_uat_binding_guard VALUES (1, ?)').run(otherKey), /binding already exists/);
  assert.throws(() => db.prepare('UPDATE issue348_uat_binding_guard SET binding_sha256 = ?').run(otherKey), /binding is immutable/);
  assert.throws(() => db.exec('DELETE FROM issue348_uat_binding_guard'), /binding is retained/);
  assert.equal(db.prepare('SELECT binding_sha256 FROM issue348_uat_binding_guard').get().binding_sha256, scope);
});
