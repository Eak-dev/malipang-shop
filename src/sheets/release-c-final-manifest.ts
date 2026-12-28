import { readProjectionManifest, type FinalProjection } from './release-final-postimage';

type Scope = {
  round_id:string;spreadsheet_id:string;c_job_id:string;c_expense_id:string;c_source_revision:number;c_source_digest:string;
  plan_digest:string;receipt_digest:string;plan_json:string;daily_sheet_id:number;daily_sheet_name:string;
  raw_sheet_id:number;raw_sheet_name:string;detail_sheet_id:number;detail_sheet_name:string;
};
type ProofRow = {row_json:string;row_count:number|null};
type Inventory = {total:number;unverified:number};
type FinalManifest = {
  manifest:string;projections:FinalProjection[];rawRows:number;detailRows:number|null;
};

const scope = `spreadsheet_id=? AND round_id=? AND c_job_id=? AND c_expense_id=? AND c_source_revision=? AND c_source_digest=?`;

/** Read the business journals pinned by the ordered C plan. The FINAL
 * operation separately checks the current claim, grant and provider snapshot. */
export async function readReleaseCFinalManifest(db:D1Database,p:Scope):Promise<FinalManifest|null> {
  let ordered:unknown;
  try{ordered=JSON.parse(p.plan_json);}catch{return null;}
  if(!Array.isArray(ordered)||ordered.length>500||new Set(ordered).size!==ordered.length||
      ordered.some(value=>typeof value!=='string'||!/^item_[A-Za-z0-9_-]{1,128}$/.test(value)))return null;

  const pins=[p.spreadsheet_id,p.round_id,p.c_job_id,p.c_expense_id,p.c_source_revision,p.c_source_digest];
  const hasRecurring=ordered.length>1;
  const results=await db.batch<ProofRow|Inventory>([
    db.prepare(`SELECT json_array(0,c_expense_id,'DAILY',daily_sheet_id,daily_sheet_name,1,c_source_revision,c_source_digest,
      c_claim_token,target_row,before_rows,before_columns,marker,payload_digest,prepare_token,dispatch_token,request_digest,
      preimage_digest,proof_digest) AS row_json,NULL AS row_count
      FROM serial_pilot_release_c_daily_proof_positive WHERE ${scope}
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)`).bind(...pins),
    db.prepare(`SELECT json_array(1,c_expense_id,'EXPENSE_RAW',raw_sheet_id,raw_sheet_name,1,c_source_revision,c_source_digest,
      raw_operation_token,ledger_target_row,ledger_before_rows,26,ledger_marker,ledger_payload_digest,ledger_prepare_token,
      ledger_dispatch_token,ledger_request_digest,raw_preimage_digest,raw_proof_digest) AS row_json,
      ledger_before_rows+(ledger_write_mode='APPEND') AS row_count
      FROM serial_pilot_release_c_raw_proof_positive WHERE ${scope}
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)`).bind(...pins),
    db.prepare(`SELECT json_array(stage_index+1,ledger_entity_id,'DETAIL',detail_sheet_id,detail_sheet_name,1,c_source_revision,
      c_source_digest,operation_token,ledger_target_row,ledger_before_rows,26,ledger_marker,ledger_payload_digest,
      ledger_prepare_token,ledger_dispatch_token,ledger_request_digest,detail_preimage_digest,detail_proof_digest) AS row_json,
      ledger_before_rows+(ledger_write_mode='APPEND') AS row_count
      FROM serial_pilot_release_c_detail_proof_positive WHERE ${scope} AND plan_digest=? AND receipt_digest=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)
      ORDER BY stage_index LIMIT 2`).bind(...pins,p.plan_digest,p.receipt_digest),
    db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE state<>'VERIFIED') AS unverified
      FROM stable_projection_writes WHERE spreadsheet_id=? AND entity_type='EXPENSE'
        AND (entity_id=? OR substr(entity_id,1,length(?)+1)=?||'|')
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans p
          WHERE p.round_id=? AND p.plan_digest=? AND p.receipt_digest=? AND p.plan_json=?)`).bind(
      p.spreadsheet_id,p.c_expense_id,p.c_expense_id,p.c_expense_id,p.round_id,p.plan_digest,p.receipt_digest,p.plan_json),
    ...(hasRecurring?[db.prepare(`SELECT row_json,row_count
      FROM serial_pilot_release_c_final_recurring_projection_items
      WHERE ${scope} AND plan_digest=? AND receipt_digest=?
      ORDER BY ordinal LIMIT 500`).bind(...pins,p.plan_digest,p.receipt_digest)]:[]),
  ]);
  const [daily,raw,detail,inventory,recurring]=results;
  if(results.length!==(hasRecurring?5:4)||results.some(result=>result.success!==true)||
      daily?.results?.length!==1||raw?.results?.length!==1||detail?.results?.length!==(ordered.length?1:0)||
      inventory?.results?.length!==1||(hasRecurring&&recurring?.results?.length!==ordered.length-1))return null;
  const stored=inventory.results[0] as Inventory;
  if(stored.total!==ordered.length+2||stored.unverified!==0)return null;

  const rawProof=raw.results[0] as ProofRow;
  const detailProofs=[...detail.results,...(recurring?.results??[])] as ProofRow[];
  const rawRows=rawProof.row_count,detailRows=detailProofs.at(-1)?.row_count??null;
  if(typeof rawRows!=='number'||!Number.isSafeInteger(rawRows)||rawRows<2||rawRows>5000||
      (detailProofs.length>0&&(typeof detailRows!=='number'||!Number.isSafeInteger(detailRows)||detailRows<2||detailRows>5000)))return null;
  const rows=[daily.results[0] as ProofRow,rawProof,...detailProofs];
  if(rows.some(row=>typeof row.row_json!=='string'))return null;
  const manifest='['+rows.map(row=>row.row_json).join(',')+']';
  if(manifest.length>524288)return null;
  const projections=readProjectionManifest(manifest,{...p,expense_id:p.c_expense_id,item_count:ordered.length,
    source_revision:p.c_source_revision,source_digest:p.c_source_digest},ordered);
  return projections?{manifest,projections,rawRows,detailRows}:null;
}
