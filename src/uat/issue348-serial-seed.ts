import { serialUatDigest, type SerialUatExpense } from '../../scripts/issue348-serial-uat-plan.mjs';
import { pilotUuid } from '../admin/serial-pilot-identity';
import { confirmExpenseAtomically } from '../expense/confirm';
import { sheetSyncOutboxStatement } from '../sheets/sync';

const actor = 'synthetic-issue348-seed';
const vendor = 'Synthetic #348 vendor';

export async function seedSerialUatExpense(db: D1Database, workbook: string, namespace: string, roundId: string,
  expense: SerialUatExpense, readinessGuard: D1PreparedStatement) {
  const hash = await serialUatDigest([roundId, expense.fixtureKey]);
  const uuid = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const expenseId = `exp_${namespace}_${uuid}`;
  const traceId = `issue348_seed_${uuid}`;
  const messageId = `${traceId}_message`;
  const documentId = `doc_${traceId}`;
  const hasDetails = expense.details.length > 0;
  const sourceBirth = 'EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses WHERE spreadsheet_id=? AND expense_id=?)';
  const readDraft = async () => {
    const [source, audit, documents, links, items] = await db.batch<Record<string, unknown>>([
      db.prepare(`SELECT status, version, (message_id=? AND line_user_id=? AND trace_id=? AND serial_source_namespace=?
        AND description=? AND amount_satang=? AND transaction_date=? AND payment_key=? AND source_wallet=? AND category=?
        AND branch_id IS NULL AND ${sourceBirth}) AS matches
        FROM expense_events WHERE expense_id=?`).bind(messageId, actor, traceId, namespace, expense.description,
        expense.amountSatang, expense.transactionDate, expense.paymentKey, expense.sourceWallet, expense.category,
        workbook, expenseId, expenseId),
      db.prepare(`SELECT audit_id,action,json_extract(after_json,'$.status') AS status,json_extract(after_json,'$.version') AS version
        FROM expense_audit_log WHERE expense_id=? AND action IN ('CREATE_DRAFT','CONFIRM')`).bind(expenseId),
      db.prepare(`SELECT status, (document_id=? AND message_id=? AND line_user_id=? AND trace_id=? AND document_type='RECEIPT'
        AND vendor_name=? AND document_date=? AND subtotal_satang=? AND final_paid_satang=? AND needs_review=0
        AND legal_vendor_name IS NULL AND document_number IS NULL AND order_id IS NULL AND normalized_json IS NULL AND image_key IS NULL) AS matches
        FROM expense_documents WHERE expense_id=?`).bind(documentId, `${messageId}_doc`, actor, traceId, vendor,
        expense.transactionDate, expense.amountSatang, expense.amountSatang, expenseId),
      db.prepare('SELECT document_id,relation_type,match_method FROM expense_document_links WHERE expense_id=?').bind(expenseId),
      db.prepare(`SELECT item_id,document_id,expense_id,seller_key,product_code,description,quantity,unit,unit_price_satang,
        discount_satang,line_total_satang,needs_review FROM expense_document_items
        WHERE expense_id=? OR document_id=? ORDER BY item_id`).bind(expenseId, documentId),
    ]);
    if ([source, audit, documents, links, items].some(result => result?.success !== true || !Array.isArray(result.results))) {
      throw Error('SEED_UNVERIFIED');
    }
    const row = source?.results?.[0];
    if (!row) return null;
    const document = documents?.results?.[0], link = links?.results?.[0];
    const draftAudit = audit?.results?.find(entry => entry.action === 'CREATE_DRAFT');
    const confirmedAudit = audit?.results?.find(entry => entry.action === 'CONFIRM');
    let matches = row.matches === 1 && row.version === 1 && (row.status === 'WAITING_CONFIRM' || row.status === 'CONFIRMED') &&
      draftAudit?.audit_id === `exp_audit_${traceId}` && draftAudit.status === 'WAITING_CONFIRM' && draftAudit.version === 1 &&
      (row.status === 'CONFIRMED' ? audit?.results?.length === 2 && confirmedAudit?.status === 'CONFIRMED' && confirmedAudit.version === 1
        : audit?.results?.length === 1);
    if (hasDetails) {
      matches = matches && documents?.results?.length === 1 && document?.matches === 1 && document.status === row.status &&
        links?.results?.length === 1 && link?.document_id === documentId && link.relation_type === 'PRIMARY_PURCHASE_DOCUMENT' &&
        link.match_method === 'EXACT_IDENTIFIER' &&
        items?.results?.length === expense.details.length && expense.details.every(detail => items.results?.some(item =>
          item.item_id === `item_${traceId}_${detail.fixtureKey}` && item.document_id === documentId && item.expense_id === expenseId &&
          item.seller_key === null && item.product_code === null && item.discount_satang === 0 && item.needs_review === 0 &&
          item.description === detail.description &&
          item.quantity === detail.quantity && item.unit === detail.unit && item.unit_price_satang === detail.unitPriceSatang &&
          item.line_total_satang === detail.lineTotalSatang));
    } else {
      matches = matches && documents?.results?.length === 0 && links?.results?.length === 0 && items?.results?.length === 0;
    }
    if (!matches) throw Error('SEED_UNVERIFIED');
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
  const outbox = sheetSyncOutboxStatement({ DB: db, SERIAL_JOB_PROVENANCE_ENABLED: 'true', EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED: 'true',
    GOOGLE_SPREADSHEET_ID: workbook }, { kind: 'SHEETS_SYNC', entityType: 'EXPENSE', entityKey: expenseId, entityVersion: 1, traceId },
    new Date().toISOString());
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
    ) SELECT CASE WHEN count(*)=1 THEN min(job_id) ELSE json_extract('invalid','$') END AS job_id FROM positive`)
    .bind(workbook, expenseId, traceId);
  if (state === 'WAITING_CONFIRM') {
    await confirmExpenseAtomically({ DB: db, SHEETS_SYNC_ENABLED: 'false', GOOGLE_SPREADSHEET_ID: workbook }, {
      expenseId, lineUserId: actor, traceId, actorEmployeeId: null, branchId: null,
      snapshot: { ...expense, version: 1 },
      ...(hasDetails ? { documentSnapshot: { documentId, normalizedJson: null, updatedAt: null } } : {}),
    }, { before: readinessGuard, after: [outbox, positiveJob] });
    state = await readDraft();
  }
  if (state !== 'CONFIRMED') throw Error('SEED_UNVERIFIED');
  const [guard, positive] = await db.batch<{ job_id: string }>([readinessGuard, positiveJob]);
  const jobId = positive?.results?.[0]?.job_id;
  if (!guard?.success || !positive?.success || !jobId || !pilotUuid.test(jobId)) throw Error('SEED_UNVERIFIED');
  return { role: expense.role, expenseId, jobId };
}
