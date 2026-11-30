import { serialUatDigest, type SerialUatExpense } from '../../scripts/issue348-serial-uat-plan.mjs';
import { pilotUuid } from '../admin/serial-pilot-identity';
import { confirmExpenseAtomically } from '../expense/confirm';
import { sheetSyncOutboxStatement } from '../sheets/sync';

const actor = 'synthetic-issue348-seed';
const vendor = 'Synthetic #348 vendor';
const sourceBirth = 'EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses WHERE spreadsheet_id=? AND expense_id=?)';

export async function serialUatExpenseIdentity(namespace: string, roundId: string, expense: SerialUatExpense) {
  const hash = await serialUatDigest([roundId, expense.fixtureKey]);
  const uuid = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const traceId = `issue348_seed_${uuid}`;
  return { expenseId: `exp_${namespace}_${uuid}`, traceId, messageId: `${traceId}_message`, documentId: `doc_${traceId}` };
}

type SourceIdentity = Awaited<ReturnType<typeof serialUatExpenseIdentity>>;

/** Same source proof for seeding and for sealing the synthetic fixture. */
export function serialUatExpenseProof(workbook: string, namespace: string, expense: SerialUatExpense,
  { expenseId, traceId, messageId, documentId }: SourceIdentity) {
  const detailProof = expense.details.length ? `
    (SELECT count(*) FROM expense_documents d WHERE d.expense_id=e.expense_id)=1
    AND EXISTS(SELECT 1 FROM expense_documents d WHERE d.expense_id=e.expense_id AND d.document_id=? AND d.message_id=?
      AND d.line_user_id=? AND d.trace_id=? AND d.document_type='RECEIPT' AND d.status=e.status AND d.vendor_name=?
      AND d.document_date=? AND d.subtotal_satang=? AND d.final_paid_satang=? AND d.needs_review=0
      AND d.legal_vendor_name IS NULL AND d.document_number IS NULL AND d.order_id IS NULL
      AND d.normalized_json IS NULL AND d.image_key IS NULL)
    AND (SELECT count(*) FROM expense_document_links l WHERE l.expense_id=e.expense_id)=1
    AND EXISTS(SELECT 1 FROM expense_document_links l WHERE l.expense_id=e.expense_id AND l.document_id=?
      AND l.relation_type='PRIMARY_PURCHASE_DOCUMENT' AND l.match_method='EXACT_IDENTIFIER')
    AND (SELECT count(*) FROM expense_document_items i WHERE i.expense_id=e.expense_id OR i.document_id=?)=?
    AND NOT EXISTS(SELECT 1 FROM json_each(?) d WHERE NOT EXISTS(SELECT 1 FROM expense_document_items i
      WHERE i.item_id=json_extract(d.value,'$.itemId') AND i.document_id=? AND i.expense_id=e.expense_id
      AND i.seller_key IS NULL AND i.product_code IS NULL AND i.discount_satang=0 AND i.needs_review=0
      AND i.description=json_extract(d.value,'$.description') AND i.quantity=json_extract(d.value,'$.quantity')
      AND i.unit=json_extract(d.value,'$.unit') AND i.unit_price_satang=json_extract(d.value,'$.unitPriceSatang')
      AND i.line_total_satang=json_extract(d.value,'$.lineTotalSatang')))` : `
    NOT EXISTS(SELECT 1 FROM expense_documents d WHERE d.expense_id=e.expense_id)
    AND NOT EXISTS(SELECT 1 FROM expense_document_links l WHERE l.expense_id=e.expense_id)
    AND NOT EXISTS(SELECT 1 FROM expense_document_items i WHERE i.expense_id=e.expense_id OR i.document_id=?)`;
  const detailArgs = expense.details.length ? [documentId, `${messageId}_doc`, actor, traceId, vendor,
    expense.transactionDate, expense.amountSatang, expense.amountSatang, documentId, documentId, expense.details.length,
    JSON.stringify(expense.details.map(row => ({ ...row, itemId: `item_${traceId}_${row.fixtureKey}` }))), documentId] : [documentId];
  return {
    sql: `SELECT e.status, (e.message_id=? AND e.line_user_id=? AND e.trace_id=? AND e.serial_source_namespace=?
      AND e.description=? AND e.amount_satang=? AND e.transaction_date=? AND e.payment_key=? AND e.source_wallet=? AND e.category=?
      AND e.branch_id IS NULL AND e.version=1 AND (e.status IN ('WAITING_CONFIRM','CONFIRMED')) AND ${sourceBirth}
      AND EXISTS(SELECT 1 FROM expense_audit_log a WHERE a.expense_id=e.expense_id AND a.action='CREATE_DRAFT' AND a.audit_id=?
        AND json_extract(a.after_json,'$.status')='WAITING_CONFIRM' AND json_extract(a.after_json,'$.version')=1)
      AND (SELECT count(*) FROM expense_audit_log a WHERE a.expense_id=e.expense_id AND a.action IN ('CREATE_DRAFT','CONFIRM'))=
        CASE WHEN e.status='CONFIRMED' THEN 2 ELSE 1 END
      AND (e.status='WAITING_CONFIRM' OR EXISTS(SELECT 1 FROM expense_audit_log a WHERE a.expense_id=e.expense_id AND a.action='CONFIRM'
        AND json_extract(a.after_json,'$.status')='CONFIRMED' AND json_extract(a.after_json,'$.version')=1))
      AND ${detailProof}) AS matches FROM expense_events e WHERE e.expense_id=?`,
    args: [messageId, actor, traceId, namespace, expense.description, expense.amountSatang, expense.transactionDate, expense.paymentKey,
      expense.sourceWallet, expense.category, workbook, expenseId, `exp_audit_${traceId}`, ...detailArgs, expenseId],
  };
}

export function confirmedUatExpenseGuard(db: D1Database, proof: ReturnType<typeof serialUatExpenseProof>) {
  return db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM (${proof.sql}) WHERE status='CONFIRMED' AND matches=1)
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...proof.args);
}

export async function seedSerialUatExpense(db: D1Database, workbook: string, namespace: string, roundId: string,
  expense: SerialUatExpense, precedingExpense: SerialUatExpense | undefined, readinessGuard: D1PreparedStatement) {
  const identity = await serialUatExpenseIdentity(namespace, roundId, expense);
  const preceding = precedingExpense && await serialUatExpenseIdentity(namespace, roundId, precedingExpense);
  const { expenseId, traceId, messageId, documentId } = identity;
  const hasDetails = expense.details.length > 0;
  const fixtureProof = serialUatExpenseProof(workbook, namespace, expense, identity);
  const readDraft = async () => {
    const row = await db.prepare(fixtureProof.sql).bind(...fixtureProof.args).first<{ status: string; matches: number }>();
    if (!row) return null;
    if (row.matches !== 1) throw Error('SEED_UNVERIFIED');
    return row.status;
  };

  let state = await readDraft();
  if (state === null) {
    const now = new Date().toISOString();
    const statements = [
      db.prepare(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,
        category,transaction_date,status,trace_id,created_at,serial_source_namespace) VALUES (?,?,?,?,?,?,?,?,?,'WAITING_CONFIRM',?,?,?)`)
        .bind(expenseId, messageId, actor, expense.description, expense.amountSatang, expense.paymentKey, expense.sourceWallet,
          expense.category, expense.transactionDate, traceId, now, namespace),
      db.prepare(`INSERT INTO expense_audit_log(audit_id,action,expense_id,reason,after_json,created_at)
        VALUES (?,'CREATE_DRAFT',?,'Synthetic Issue #348 UAT',json_object('status','WAITING_CONFIRM','version',1),?)`)
        .bind(`exp_audit_${traceId}`, expenseId, now),
    ];
    if (hasDetails) {
      statements.push(
        db.prepare(`INSERT INTO expense_documents(document_id,message_id,line_user_id,document_type,status,trace_id,created_at,
          expense_id,vendor_name,document_date,subtotal_satang,final_paid_satang,needs_review)
          VALUES (?,?,?,'RECEIPT','WAITING_CONFIRM',?,?,?,?,?,?,?,0)`).bind(documentId, `${messageId}_doc`, actor, traceId, now,
          expenseId, vendor, expense.transactionDate, expense.amountSatang, expense.amountSatang),
        db.prepare(`INSERT INTO expense_document_links(link_id,expense_id,document_id,relation_type,match_method,created_at)
          VALUES (?,?,?,'PRIMARY_PURCHASE_DOCUMENT','EXACT_IDENTIFIER',?)`).bind(`link_${traceId}`, expenseId, documentId, now),
        ...expense.details.map(detail => db.prepare(`INSERT INTO expense_document_items(item_id,document_id,expense_id,description,
          quantity,unit,unit_price_satang,discount_satang,line_total_satang,needs_review,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,0,?,0,?,?)`).bind(`item_${traceId}_${detail.fixtureKey}`, documentId, expenseId, detail.description,
          detail.quantity, detail.unit, detail.unitPriceSatang, detail.lineTotalSatang, now, now)),
      );
    }
    const positiveBirth = db.prepare(`SELECT CASE WHEN ${sourceBirth} THEN 1 ELSE json_extract('invalid','$') END AS ok`)
      .bind(workbook, expenseId);
    try { await db.batch([readinessGuard, ...statements, positiveBirth]); }
    catch { /* A competing request or lost reply may already have committed the same draft. */ }
    state = await readDraft();
  }
  const previousJob = `SELECT updated_at FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND trace_id=? AND entity_version=1
    AND status='PENDING' AND serial_provenance_version=1 AND serial_lease_generation=0 AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL`;
  // The normal producer supports legacy jobs with unknown provenance. This
  // fixture requires positive provenance, so fail the batch if it is absent.
  const positiveJob = db.prepare(`WITH positive AS (
    SELECT j.job_id FROM sync_jobs j JOIN continuous_daily_post_cutover_expenses p ON p.expense_id=j.entity_key AND p.spreadsheet_id=?
    WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=1 AND j.trace_id=? AND j.status='PENDING'
    AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL
    AND j.serial_provenance_version=1 AND j.serial_lease_generation=0
    AND length(j.job_id)=36 AND substr(j.job_id,9,1)='-' AND substr(j.job_id,14,1)='-'
    AND substr(j.job_id,19,1)='-' AND substr(j.job_id,24,1)='-' AND length(replace(j.job_id,'-',''))=32
    AND replace(j.job_id,'-','') NOT GLOB '*[^0-9a-f]*'
    ${preceding ? `AND (${previousJob})<j.updated_at` : ''}
    ) SELECT CASE WHEN count(*)=1 THEN min(job_id) ELSE json_extract('invalid','$') END AS job_id FROM positive`)
    .bind(workbook, expenseId, traceId, ...(preceding ? [preceding.expenseId, preceding.traceId] : []));
  if (state === 'WAITING_CONFIRM') {
    const previousStamp = preceding && await db.prepare(previousJob).bind(preceding.expenseId, preceding.traceId).first<{ updated_at: string }>();
    const now = Date.now();
    const order = preceding ? Date.parse(previousStamp?.updated_at ?? '') + 1 : now;
    if (!Number.isFinite(order)) throw Error('SEED_UNVERIFIED');
    const outbox = sheetSyncOutboxStatement({ DB: db, SERIAL_JOB_PROVENANCE_ENABLED: 'true', EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED: 'true',
      GOOGLE_SPREADSHEET_ID: workbook }, { kind: 'SHEETS_SYNC', entityType: 'EXPENSE', entityKey: expenseId, entityVersion: 1, traceId },
      new Date(Math.max(now, order)).toISOString());
    await confirmExpenseAtomically({ DB: db, SHEETS_SYNC_ENABLED: 'false', GOOGLE_SPREADSHEET_ID: workbook }, {
      expenseId, lineUserId: actor, traceId, actorEmployeeId: null, branchId: null,
      snapshot: { ...expense, version: 1 },
      ...(hasDetails ? { documentSnapshot: { documentId, normalizedJson: null, updatedAt: null } } : {}),
    }, { before: readinessGuard, after: [confirmedUatExpenseGuard(db, fixtureProof), outbox, positiveJob] });
    state = await readDraft();
  }
  if (state !== 'CONFIRMED') throw Error('SEED_UNVERIFIED');
  const [guard, positive] = await db.batch<{ job_id: string }>([readinessGuard, positiveJob]);
  const jobId = positive?.results?.[0]?.job_id;
  if (!guard?.success || !positive?.success || !jobId || !pilotUuid.test(jobId)) throw Error('SEED_UNVERIFIED');
  return { role: expense.role, expenseId, jobId };
}
