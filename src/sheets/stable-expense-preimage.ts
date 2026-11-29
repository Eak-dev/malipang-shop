import type {Env} from '../types';

type ExpensePreimageKey={book:string;entity:string;projection:'DAILY'|'EXPENSE_RAW'|'DETAIL';sheetId:number;
 sheetName:string;version:number;sourceDigest:string;width:number};

export function prepareStableExpensePreimage(db:D1Database,input:ExpensePreimageKey,digest:string):D1PreparedStatement{
 // changes() is scoped to the immediately preceding VERIFIED transition in
 // the same D1 batch; a failed/stale lease must never capture a preimage.
 return db.prepare(`INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at) SELECT ?,'EXPENSE',?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1`)
  .bind(input.book,input.entity,input.projection,input.sheetId,input.sheetName,input.version,input.sourceDigest,input.width,digest);
}

/** Construct an insert for the same D1 transaction that moves the already
 * read-back projection to VERIFIED. Never creates an image for a legacy row. */
export async function stableExpensePreimageStatement(env:Env,input:ExpensePreimageKey&{row:unknown[]}):Promise<D1PreparedStatement|null>{
 const flag=env.STABLE_CANCELLATION_PREIMAGE_ENABLED;
 if(flag===undefined||flag==='false')return null;
 if(flag!=='true'||env.GOOGLE_SPREADSHEET_ID!==input.book||!input.book||!input.entity||!input.sheetName||!Number.isSafeInteger(input.sheetId)||input.sheetId<0||!Number.isSafeInteger(input.version)||input.version<1||!/^\w+$/.test(input.projection))throw Error('STABLE_PREIMAGE_INVALID');
 const digest=await stableExpensePreimageDigest(input.row,input.width);
 if(env.STABLE_CANCELLATION_PREIMAGE_ENABLED!==flag||env.GOOGLE_SPREADSHEET_ID!==input.book)throw Error('STABLE_PREIMAGE_SCOPE_CHANGED');
 return prepareStableExpensePreimage(env.DB,input,digest);
}

/** Compare a current projection row to the canonical retained preimage. */
export async function stableExpensePreimageDigest(row:unknown[],width:number):Promise<string>{
 if(!Number.isSafeInteger(width)||width<1||width>100||!Array.isArray(row)||row.length>width||
   row.some(v=>v!==null&&v!==undefined&&typeof v!=='string'&&typeof v!=='boolean'&&!(typeof v==='number'&&Number.isFinite(v))))throw Error('STABLE_PREIMAGE_INVALID');
 const cells=Array.from({length:width},(_,i)=>row[i]===undefined||row[i]===''?null:row[i]);
 const json=JSON.stringify(cells);if(new TextEncoder().encode(json).length>32000)throw Error('STABLE_PREIMAGE_INVALID');
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json))),v=>v.toString(16).padStart(2,'0')).join('');
}
