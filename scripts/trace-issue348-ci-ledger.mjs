import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const path = 'dist/sheets/release-c-detail-ledger.js';
const original = readFileSync(path, 'utf8');
const entry = 'async function dispatchReleaseCDetailLedger(env, job, selection) {\n';
const entryIndex = original.indexOf(entry) + entry.length;
assert.ok(entryIndex >= entry.length, 'The exact dispatcher was compiled');

const marks = [
  ['const scope = await db.prepare', 'read-live-authority'],
  ['const pause = await db.prepare', 'read-retained-pause'],
  ['const ready = await ', 'read-raw-ready'],
  ['const source = await readSource', 'read-source'],
  ['const budget = new ', 'issue-oauth-lease'],
  ['const image = await ', 'verify-raw-before-image'],
  ['const before = captured', 'verified-raw-before-image'],
  ['const saved = await db.prepare', 'insert-preparation'],
  ['const oneUse =', 'preparation-written'],
  ['await (0, client_1.batchUpdateSpreadsheetWithReply)', 'start-guarded-dispatch'],
  ['const last = await ', 'read-final-sheet-snapshot'],
  ['const consumed = await db.prepare', 'insert-spend'],
  ['if (consumed?.', 'spend-returned'],
  ['oauth.tokenFor(sheets);', 'check-oauth-token'],
];
const prefix = '    const started = performance.now();\n' +
  '    const trace = (step) => console.error("issue348-ci", step, Math.round(performance.now() - started), "ms");\n';
let tail = original.slice(entryIndex).split('\n').flatMap((line, index) => {
  const statement = line.trim();
  const indent = line.slice(0, line.length - line.trimStart().length);
  const mark = marks.find(([start]) => statement.startsWith(start));
  if (mark) return [indent + 'trace(' + JSON.stringify(mark[1]) + ');', line];
  if (statement === 'return reconcile;') {
    return [indent + 'return (trace("return-' + (index + 1) + '"), reconcile);'];
  }
  if (statement === 'catch {') {
    return [indent + 'catch (error) {',
      indent + '    const message = [error?.message, error?.cause?.message, error?.cause?.cause?.message].filter(Boolean).join(" | ");',
      indent + '    const tag = message.match(/release C DETAIL [a-z ]+(?:unverified|unapplied|retained)|too many (?:columns|terms|SQL variables|levels of trigger recursion)|string or blob too big|malformed JSON|JSON cannot hold BLOB values|CHECK constraint failed|FOREIGN KEY constraint failed|UNIQUE constraint failed|not authorized|interrupted|GOOGLE_OAUTH_[A-Z_]+|C_DETAIL_LEDGER_[A-Z_]+|SQLITE_[A-Z_]+|D1_ERROR|BINDING_BUDGET_[A-Z_]+/g)?.join("+") ?? "OTHER";',
      indent + '    trace("exception-" + tag);'];
  }
  return [line];
}).join('\n');


const preparationStart = tail.indexOf('const saved = await db.prepare');
const preparationEnd = tail.indexOf('.first();', preparationStart);
assert.ok(preparationStart > 0 && preparationEnd > preparationStart);
const probe = `
      const saved = await preparation.first().catch(async originalError => {
        // The Workerd fixture is disposable and contains only synthetic data.
        // These D1-only queries cannot reach Google or the Queue.
        const probe = async (label, statements) => {
          try {
            for (const sql of statements) await bound.db.prepare(sql).run();
            const result = await preparation.first();
            trace("probe-" + label + (result ? "-ROW" : "-NO_ROW"));
            return Boolean(result);
          } catch (error) {
            const tags = String(error?.message ?? error).match(/SQLITE_[A-Z_]+|D1_ERROR/g)?.join("+") ?? "OTHER";
            trace("probe-" + label + "-" + tags);
            return false;
          }
        };
        if (String(originalError?.message ?? originalError).includes("SQLITE_NOMEM")) {
          const withoutCatalogue = await probe("without-catalogue", [
            "DROP VIEW serial_pilot_release_c_detail_ledger_integrity",
            "CREATE VIEW serial_pilot_release_c_detail_ledger_integrity AS SELECT 1 AS verified",
          ]);
          if (!withoutCatalogue) {
            const withoutApply = await probe("without-apply-trigger", [
              "DROP TRIGGER serial_pilot_release_c_detail_ledger_prepare_apply",
            ]);
            if (!withoutApply) await probe("without-before-trigger", [
              "DROP TRIGGER serial_pilot_release_c_detail_ledger_prepare_guard",
            ]);
          }
        }
        throw originalError;
      });
`;
tail = tail.slice(0, preparationStart) +
  tail.slice(preparationStart, preparationEnd).replace('const saved = await db.prepare', 'const preparation = db.prepare') + ';' +
  probe + tail.slice(preparationEnd + '.first();'.length);

assert.ok(tail.includes('trace("insert-spend")'), 'Spend diagnostic was inserted');
assert.ok(tail.includes('trace("exception-"'), 'Exception diagnostic was inserted');
writeFileSync(path, original.slice(0, entryIndex) + prefix + tail);
