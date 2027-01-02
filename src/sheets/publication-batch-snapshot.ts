import type {Env} from '../types';
import {requiresTypedReports} from './daily-layout';
import {dailyNames} from './daily-names';
import {batchGetSheetFormulaValues,readPublicationGrid,getSpreadsheetSheetProperties,type ContinuousSheetsReadPolicy} from './client';
import {columnName} from './daily-expense';
import {ReviewRequestBudget} from './review-request-budget';
import type {GoogleOAuthLease} from './google-auth';
import {withProviderReadAuthority} from './approved-sheet-read';
import {batchGetExactSheetValues,readEvidenceRange} from './exact-range-read';

export type PublicationSnapshotSpec={sheetId:number;sheetName:string;rows:number;columns:number;startRow?:number;endRow?:number;startColumn?:number;endColumn?:number};
export type PublicationBatchSnapshot={specs:readonly PublicationSnapshotSpec[];metadata:Array<{sheetId:number;title:string;rowCount:number;columnCount:number}>;formula:unknown[][][];formulaCells?:boolean[][][];effective:unknown[][][]};

/** Read multiple exact sheets with two bounded value requests and a metadata
 * read on each side. This is not an atomic Sheets snapshot or writer lock:
 * callers must verify domain invariants and repeat it at their dispatch and
 * readback fences. All HTTP attempts and OAuth consume the supplied budget. */
export async function capturePublicationBatchSnapshot(env:Env,specs:readonly PublicationSnapshotSpec[],budget:ReviewRequestBudget,oauthLease?:GoogleOAuthLease,authorizeRead?:()=>Promise<boolean>):Promise<PublicationBatchSnapshot>{
 if(!(budget instanceof ReviewRequestBudget)||!Array.isArray(specs)||specs.length<1||specs.length>64||specs.some(s=>!s||!Number.isSafeInteger(s.sheetId)||s.sheetId<0||typeof s.sheetName!=='string'||!s.sheetName||s.sheetName!==s.sheetName.trim()||s.sheetName.length>80||!Number.isSafeInteger(s.rows)||s.rows<1||s.rows>10000||!Number.isSafeInteger(s.columns)||s.columns<1||s.columns>100||![s.startRow??1,s.endRow??s.rows,s.startColumn??1,s.endColumn??s.columns].every(Number.isSafeInteger)||(s.startRow??1)<1||(s.endRow??s.rows)>(s.rows)||(s.startRow??1)>(s.endRow??s.rows)||(s.startColumn??1)<1||(s.endColumn??s.columns)>s.columns||(s.startColumn??1)>(s.endColumn??s.columns)))throw Error('PUBLICATION_SNAPSHOT_INVALID');
 const byId=new Map<number,string>(),byName=new Map<string,number>(),regions=new Set<string>();
 for(const s of specs){const identity=JSON.stringify([s.sheetName,s.rows,s.columns]),nameIdentity=byName.get(s.sheetName),idIdentity=byId.get(s.sheetId),region=JSON.stringify([s.sheetId,s.startRow??1,s.endRow??s.rows,s.startColumn??1,s.endColumn??s.columns]);if(idIdentity!==undefined&&idIdentity!==identity||nameIdentity!==undefined&&nameIdentity!==s.sheetId||regions.has(region))throw Error('PUBLICATION_SNAPSHOT_INVALID');byId.set(s.sheetId,identity);byName.set(s.sheetName,s.sheetId);regions.add(region);}
 const tabs=dailyNames(env),layout=env.DAILY_REPORT_2027,typedReports=requiresTypedReports(env);
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,policy:ContinuousSheetsReadPolicy={kind:'continuous-expense',budget,...oauthLease?{oauthLease}:{}};if(!book)throw Error('PUBLICATION_SNAPSHOT_INVALID');
 const stable=()=>{tabs.assertStable();return env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.DAILY_REPORT_2027===layout;};
 const read=<T>(request:(p:ContinuousSheetsReadPolicy)=>Promise<T>)=>withProviderReadAuthority(env,
  authorizeRead?{...policy,authorizeRead,authorizeOnceWithOAuthLease:true}:policy,request);
 const ranges=specs.map(s=>`'${s.sheetName.replace(/'/g,"''")}'!${columnName(s.startColumn??1)}${s.startRow??1}:${columnName(s.endColumn??s.columns)}${s.endRow??s.rows}`);
 if(ranges.reduce((n,r)=>n+encodeURIComponent(r).length+8,0)>14000)throw Error('PUBLICATION_SNAPSHOT_RANGE_LIMIT');
 const before=await read(p=>getSpreadsheetSheetProperties(env,p));
 const match=(s:PublicationSnapshotSpec,metadata:typeof before)=>metadata.some(x=>x.sheetId===s.sheetId&&x.title===s.sheetName&&x.rowCount===s.rows&&x.columnCount===s.columns);
 if(!stable()||specs.some(s=>!match(s,before)))throw Error('PUBLICATION_SNAPSHOT_TARGET');
 let formula:unknown[][][],effective:unknown[][][],formulaCells:boolean[][][]|undefined;
 if(typedReports){
  const grid=await read(p=>readPublicationGrid(env,ranges,p));
  if(!stable())throw Error('PUBLICATION_SNAPSHOT_CHANGED');
  const typed=publicationCells(grid,book,specs);
  effective=typed.effective;
  formulaCells=typed.masks;
  formula=await read(p=>authorizeRead
   ?batchGetExactSheetValues(env,ranges,'FORMULA',p,typed.masks)
   :batchGetSheetFormulaValues(env,ranges,p,typed.masks));
  for(const cell of typed.formulas){
   if(formula[cell.i]?.[cell.r]?.[cell.c]!==cell.value)throw Error('PUBLICATION_SNAPSHOT_CHANGED');
  }
 }else{
  formula=await read(p=>readEvidenceRange(env,ranges,'FORMULA',authorizeRead?{...p,exactRanges:true}:p));
  effective=await read(p=>readEvidenceRange(env,ranges,'EFFECTIVE',authorizeRead?{...p,exactRanges:true}:p));
 }
 const after=await read(p=>getSpreadsheetSheetProperties(env,p));
 if(!stable()||JSON.stringify(before)!==JSON.stringify(after)||formula.length!==specs.length||effective.length!==specs.length)throw Error('PUBLICATION_SNAPSHOT_CHANGED');
 const valid=(data:unknown[][][],i:number)=>Array.isArray(data[i])&&data[i]!.length<=(specs[i]!.endRow??specs[i]!.rows)-(specs[i]!.startRow??1)+1&&data[i]!.every(r=>Array.isArray(r)&&r.length<=(specs[i]!.endColumn??specs[i]!.columns)-(specs[i]!.startColumn??1)+1&&r.every(v=>v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)));
 if(specs.some((_,i)=>!valid(formula,i)||!valid(effective,i)))throw Error('PUBLICATION_SNAPSHOT_SHAPE');
 return{specs:specs.map(s=>({...s})),metadata:before.map(s=>({...s})),formula,effective,...formulaCells?{formulaCells}:{}};
}

type Dict=Record<string,unknown>;
const object=(x:unknown):x is Dict=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function invalid():never{throw Error('SHEETS_VALUES_IDENTITY_UNVERIFIED');}
function serialValue(value:unknown){
 if(value===undefined)return null;
 if(!object(value)||Object.keys(value).length!==1)return invalid();
 if(typeof value.stringValue==='string')return value.stringValue;
 if(typeof value.boolValue==='boolean')return value.boolValue;
 if(typeof value.numberValue==='number'&&Number.isFinite(value.numberValue))return value.numberValue;
 return invalid();
}

// Sheets groups ranges by tab. Never infer identity from array position or
// reuse a grid for two rectangles which share an ambiguous origin.
function publicationCells(body:unknown,book:string,specs:readonly PublicationSnapshotSpec[]){
 if(!object(body)||body.spreadsheetId!==book||!Array.isArray(body.sheets))return invalid();
 const grids=new Map<string,Dict>(),seen=new Set<number>();
 for(const sheet of body.sheets){
  if(!object(sheet)||!object(sheet.properties)||!Array.isArray(sheet.data))return invalid();
  const {sheetId,title}=sheet.properties;
  if(typeof sheetId!=='number'||seen.has(sheetId)||!specs.some(s=>s.sheetId===sheetId&&s.sheetName===title))return invalid();
  seen.add(sheetId);
  for(const grid of sheet.data){
   if(!object(grid))return invalid();
   const key=JSON.stringify([sheetId,grid.startRow===undefined?0:grid.startRow,grid.startColumn===undefined?0:grid.startColumn]);
   if(grids.has(key))return invalid();
   grids.set(key,grid);
  }
 }
 if(grids.size!==specs.length)return invalid();
 const masks:boolean[][][]=[],formulas:Array<{i:number;r:number;c:number;value:string}>=[];
 const effective=specs.map((s,i)=>{
  const row=(s.startRow??1)-1,col=(s.startColumn??1)-1,key=JSON.stringify([s.sheetId,row,col]);
  const grid=grids.get(key);
  if(!grid)return invalid();
  grids.delete(key);
  const rows=grid.rowData===undefined?[]:grid.rowData;
  if(!Array.isArray(rows)||rows.length>(s.endRow??s.rows)-row)return invalid();
  const mask:boolean[][]=[];masks.push(mask);
  return rows.map((entry:unknown,r:number)=>{
   if(!object(entry))return invalid();
   const cells=entry.values===undefined?[]:entry.values;
   if(!Array.isArray(cells)||cells.length>(s.endColumn??s.columns)-col)return invalid();
   const line:boolean[]=[];mask.push(line);
   return cells.map((cell:unknown,c:number)=>{
    if(!object(cell))return invalid();
    const entered=cell.userEnteredValue;
    if(entered!==undefined&&!object(entered))return invalid();
    const value=entered?.formulaValue;
    if(value!==undefined){
     if(typeof value!=='string'||!value.startsWith('='))return invalid();
     formulas.push({i,r,c,value});
    }
    line.push(value!==undefined);
    return serialValue(cell.effectiveValue);
   });
  });
 });
 return {masks,effective,formulas};
}

/** Resolve an exact bounded rectangle from one captured phase. If more than
 * one captured region covers it, every overlap must agree. Never share a
 * snapshot across the pre-dispatch/post-dispatch boundary. */
export function publicationSnapshotRange(snapshot:PublicationBatchSnapshot,sheetId:number,startRow:number,endRow:number,startColumn:number,endColumn:number,mode:'FORMULA'|'EFFECTIVE'):unknown[][]{
 if(!snapshot||!Number.isSafeInteger(sheetId)||![startRow,endRow,startColumn,endColumn].every(Number.isSafeInteger)||startRow<1||startColumn<1||endRow<startRow||endColumn<startColumn||!['FORMULA','EFFECTIVE'].includes(mode))throw Error('PUBLICATION_SNAPSHOT_RANGE');
 const found=snapshot.specs.flatMap((s,i)=>s.sheetId===sheetId&&(s.startRow??1)<=startRow&&(s.endRow??s.rows)>=endRow&&(s.startColumn??1)<=startColumn&&(s.endColumn??s.columns)>=endColumn?[i]:[]);
 if(!found.length)throw Error('PUBLICATION_SNAPSHOT_RANGE_MISSING');
 const data=mode==='FORMULA'?snapshot.formula:snapshot.effective;
 const select=(i:number)=>{const s=snapshot.specs[i]!,rows=data[i]!;return Array.from({length:endRow-startRow+1},(_,r)=>Array.from({length:endColumn-startColumn+1},(_,c)=>rows[startRow-(s.startRow??1)+r]?.[startColumn-(s.startColumn??1)+c]??null));};
 const result=select(found[0]!);for(const i of found.slice(1))if(JSON.stringify(select(i))!==JSON.stringify(result))throw Error('PUBLICATION_SNAPSHOT_OVERLAP');return result;
}
