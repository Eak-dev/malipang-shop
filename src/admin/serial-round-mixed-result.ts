import { sha256Hex } from '../shared/ids';
import type { RoundResult } from './serial-round-store';

type Scope=readonly [roundId:string,spreadsheetId:string,fingerprint:string];
type Evidence={revision:number;member_evidence:string};
type Stored=Evidence&{selected_count:number;closed_at:string;result_digest:string};
const digest=/^[a-f0-9]{64}$/;
const validEvidence={
  VERIFIED:'FULL_READBACK',PARKED:'PARKED_UNADOPTED',RECONCILE:'UNVERIFIED',NOT_STARTED:'NO_PROVIDER_WRITE',
} as const;

function resultDigest(scope:Scope,record:Evidence){
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_ROUND_CLOSE_V2',...scope,
    record.revision,record.member_evidence])).buffer);
}

async function mixedSchemaInstalled(db:D1Database){
  return (await db.prepare(`SELECT 1 AS ok FROM sqlite_schema WHERE type='view'
    AND name='serial_pilot_release_round_mixed_integrity'`).first<{ok:number}>())?.ok===1;
}

export async function hasScopedB(db:D1Database,scope:Scope){
  return (await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_b_reservations
    WHERE round_id=? AND spreadsheet_id=? AND incident_fingerprint=?`).bind(...scope).first<{ok:number}>())?.ok===1;
}

/** Read and check the sealed snapshot and its exact materialized results together. */
export async function readMixedReleaseRound(db:D1Database,scope:Scope){
  if(!await mixedSchemaInstalled(db))return null;
  const row=await db.prepare(`SELECT m.source_revision AS revision,m.member_evidence,m.result_digest,m.closed_at,r.selected_count
    FROM serial_pilot_release_round_mixed_closes m
    JOIN serial_pilot_release_round_scopes s ON s.round_id=m.round_id AND s.source_revision=m.source_revision
    JOIN serial_pilot_round_bindings b ON b.round_id=s.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
    JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state='CLOSED' AND r.reason='MEMBER_EVIDENCE_SEALED' AND r.closed_at=m.closed_at
    WHERE s.round_id=? AND s.spreadsheet_id=? AND s.fingerprint=? AND r.selected_count=json_array_length(m.member_evidence)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity)
      AND (SELECT count(*) FROM serial_pilot_round_results q WHERE q.round_id=m.round_id)=r.selected_count
      AND NOT EXISTS(SELECT 1 FROM json_each(m.member_evidence) a
        LEFT JOIN serial_pilot_round_items i ON i.round_id=m.round_id AND i.ordinal=a.key AND i.job_id=json_extract(a.value,'$[1]')
        LEFT JOIN serial_pilot_round_results q ON q.round_id=m.round_id AND q.job_id=i.job_id
          AND q.category=json_extract(a.value,'$[2]') AND q.evidence=json_extract(a.value,'$[3]')
          AND q.successor_job_id IS json_extract(a.value,'$[5]')
        WHERE q.job_id IS NULL OR i.ordinal IS NOT json_extract(a.value,'$[0]'))`).bind(...scope).first<Stored>();
  if(!row||!digest.test(row.result_digest)||await resultDigest(scope,row)!==row.result_digest)return null;
  const members:unknown=JSON.parse(row.member_evidence);
  if(!Array.isArray(members)||members.length!==row.selected_count||members.length>100)return null;
  const results:RoundResult[]=[];
  for(const [index,entry] of members.entries()){
    if(!Array.isArray(entry)||entry.length!==6)return null;
    const [ordinal,jobId,category,evidence,proof,successorJobId]=entry;
    if(ordinal!==index||typeof jobId!=='string'||!jobId||typeof category!=='string'||!Object.hasOwn(validEvidence,category)||
      validEvidence[category as keyof typeof validEvidence]!==evidence||
      ((category==='VERIFIED'||category==='PARKED')?(typeof proof!=='string'||!digest.test(proof)):proof!==null)||
      !(successorJobId===null||typeof successorJobId==='string'&&successorJobId!==jobId&&successorJobId.length>0))return null;
    results.push({jobId,category:category as RoundResult['category'],evidence,successorJobId});
  }
  if(new Set(results.map(result=>result.jobId)).size!==results.length)return null;
  return {outcome:'CLOSED',selected:row.selected_count,closedAt:row.closed_at,reason:'MEMBER_EVIDENCE_SEALED',resultDigest:row.result_digest,results} as const;
}

export async function readMixedCloseCandidate(db:D1Database,scope:Scope){
  if(!await mixedSchemaInstalled(db))return null;
  const candidate=await db.prepare(`SELECT revision,member_evidence FROM serial_pilot_release_round_mixed_ready
    WHERE round_id=? AND spreadsheet_id=? AND fingerprint=?`).bind(...scope).first<Evidence>();
  return candidate?{...candidate,resultDigest:await resultDigest(scope,candidate)}:null;
}

export async function prepareMixedReleaseRoundClose(db:D1Database,scope:Scope){
  return (await readMixedCloseCandidate(db,scope))?.resultDigest??null;
}

export async function closeMixedReleaseRound(db:D1Database,scope:Scope,stable:()=>boolean,expectedDigest?:string,
  approval?:{digest:string;workerVersion:string}){
  if(!stable())return;
  const expected=await readMixedCloseCandidate(db,scope);
  if(!expected||!stable()||expectedDigest!==undefined&&expected.resultDigest!==expectedDigest)return;
  const sealed=expected.resultDigest;
  const approvalSql=approval?`AND EXISTS(SELECT 1 FROM serial_pilot_release_round_close_grants g
      WHERE g.round_id=ready.round_id AND g.spreadsheet_id=ready.spreadsheet_id AND g.fingerprint=ready.fingerprint
        AND g.grant_digest=? AND g.worker_version=? AND g.result_digest=?
        AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='serial_pilot_release_round_close_grants'
          AND name IN ('serial_pilot_release_round_close_grant_insert','serial_pilot_release_round_close_grant_no_update',
            'serial_pilot_release_round_close_grant_no_delete'))=3)`:'';
  const pins=approval?[approval.digest,approval.workerVersion,sealed]:[];
  await db.prepare(`INSERT INTO serial_pilot_release_round_mixed_closes(round_id,source_revision,result_digest,member_evidence,closed_at)
    SELECT ready.round_id,ready.revision,?,ready.member_evidence,strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM serial_pilot_release_round_mixed_ready ready WHERE ready.round_id=? AND ready.spreadsheet_id=? AND ready.fingerprint=?
      AND ready.revision=? AND ready.member_evidence=? ${approvalSql}`)
    .bind(sealed,...scope,expected.revision,expected.member_evidence,...pins).run();
}
