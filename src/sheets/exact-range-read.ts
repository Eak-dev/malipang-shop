import {withProviderReadAuthority} from './approved-sheet-read';
import {dailyNames} from './daily-names';
import type {Env} from '../types';
import {fetchWithTimeout} from '../shared/async';
import {numberEnv} from '../shared/env';
import {readSheetsBody} from './bounded-response';
import {batchGetSheetEffectiveSerialValues,batchGetSheetFormulaMasks,batchGetSheetFormulaValues,type ContinuousSheetsReadPolicy} from './client';
import {getGoogleAccessToken} from './google-auth';

type BatchSheetValues={spreadsheetId?:string;valueRanges?:Array<{range?:string;majorDimension?:string;values?:unknown[][]}>};
export type EvidenceRangeReadPolicy=ContinuousSheetsReadPolicy&{readonly exactRanges?:true};

export function readEvidenceRange(env:Env,ranges:string[],mode:'FORMULA'|'EFFECTIVE',policy?:EvidenceRangeReadPolicy):Promise<unknown[][][]>{
 if(policy?.exactRanges)return batchGetExactSheetValues(env,ranges,mode,policy);
 return mode==='FORMULA'?batchGetSheetFormulaValues(env,ranges,policy):batchGetSheetEffectiveSerialValues(env,ranges,policy);
}

function normalizeSheetRange(value:unknown):string|null{
 if(typeof value!=='string')return null;
 const boundary=value.lastIndexOf('!');
 const title=value.slice(0,boundary),cells=value.slice(boundary+1);
 if(boundary<1||!/^[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?$/.test(cells))return null;
 const normalized=title.startsWith("'")&&title.endsWith("'")?title.slice(1,-1).replaceAll("''","'"):title;
 return JSON.stringify([normalized,cells.includes(':')?cells:`${cells}:${cells}`]);
}

export function exactBatchSheetValues(book:string,ranges:string[],response:BatchSheetValues):unknown[][][]{
 const entries=response?.valueRanges;
 if(response?.spreadsheetId!==book||!Array.isArray(entries)||entries.length!==ranges.length)throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');
 return ranges.map((range,index)=>{
  const entry=entries[index],requested=normalizeSheetRange(range);
  if(!requested||normalizeSheetRange(entry?.range)!==requested||entry?.majorDimension!=='ROWS'||
     (entry.values!==undefined&&(!Array.isArray(entry.values)||entry.values.some(row=>!Array.isArray(row)))))throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');
  return entry.values??[];
 });
}

/** Read exact evidence, renewing authority for any additional mask GET. */
export async function batchGetExactSheetValues(env:Env,ranges:string[],mode:'FORMULA'|'EFFECTIVE',policy:ContinuousSheetsReadPolicy,formulaMasks?:boolean[][][]):Promise<unknown[][][]>{
 if(!ranges.length)return [];
 const tabs=dailyNames(env),book=env.GOOGLE_SPREADSHEET_ID,db=env.DB;
 if(!book)throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');
 const token=await getGoogleAccessToken(env,policy.budget,policy.oauthLease);
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book)throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');
 const query=new URLSearchParams({majorDimension:'ROWS',valueRenderOption:mode==='FORMULA'?'FORMULA':'UNFORMATTED_VALUE',
  dateTimeRenderOption:mode==='FORMULA'?'FORMATTED_STRING':'SERIAL_NUMBER'});
 tabs.assertStable();
 const physical=ranges.map(tabs.range);
 for(const range of physical)query.append('ranges',range);
 const baseTimeout=numberEnv(env.EXTERNAL_API_TIMEOUT_MS,15000);
 const timeout=policy.postWriteRead?Math.max(baseTimeout,45_000):baseTimeout,deadline=Date.now()+timeout;
 policy.budget?.consumeRead();
 const label='Google Sheets exact range GET';
 const response=await fetchWithTimeout(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(book)}/values:batchGet?${query}`,{
  method:'GET',headers:{authorization:`Bearer ${token}`},redirect:'manual',
 },timeout,label);
 if(!response.ok){
  void response.body?.cancel().catch(()=>{});
  throw Error('SHEETS_EXACT_RANGE_READ_FAILED');
 }
 const body=await readSheetsBody(response,deadline-Date.now(),label);
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book)throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');
 tabs.assertStable();
 const rows=exactBatchSheetValues(book,physical,JSON.parse(new TextDecoder().decode(body)) as BatchSheetValues);
 if(mode!=='FORMULA')return rows;
 let masks=formulaMasks;
 if(masks===undefined&&env.DAILY_TAB_MAPPING!==undefined){
  masks=await withProviderReadAuthority(env,policy,approved=>{
   tabs.assertStable();
   return batchGetSheetFormulaMasks(env,ranges,approved);
  });
  tabs.assertStable();
 }
 return rows.map((matrix,i)=>tabs.formulas(matrix,masks?.[i]));
}
