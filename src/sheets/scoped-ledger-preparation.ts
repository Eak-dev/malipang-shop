import { sha256Hex } from '../shared/ids';
import { encodeLedgerCarrier, ledgerCarrierAppendRequest, ledgerCarrierFormulas, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { nextCarrierLedgerRow, verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { ledgerBeforeDigest, ledgerPayloadDigest, type LedgerEvidenceCoordinates } from './continuous-ledger-write-evidence';

export type ScopedLedgerGrid = {formula:unknown[][];effective:unknown[][];rows:number;canAppend:boolean};
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const blank=(value:unknown)=>value===undefined||value===null||value==='';

export function scopedLedgerConfirmationRequest(coordinates:LedgerEvidenceCoordinates,payload:string,reservationMarker:string) {
  const {sheetId,row,projection}=coordinates;
  return coordinates.mode==='APPEND'?ledgerCarrierAppendRequest(projection,sheetId,payload):{
    findReplace:{range:{sheetId,startRowIndex:row-1,endRowIndex:row,startColumnIndex:25,endColumnIndex:26},
      find:reservationMarker,replacement:payload,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false},
  };
}

export function scopedLedgerGridDigest(coordinates:LedgerEvidenceCoordinates,grid:Pick<ScopedLedgerGrid,'formula'|'effective'>) {
  const {projection,sheetId,beforeRows}=coordinates;
  return hash([projection==='EXPENSE_RAW'?'MP348_B_RAW_GRID_V1':'MP348_B_DETAIL_GRID_V1',
    sheetId,beforeRows,grid.formula,grid.effective]);
}

export function releaseBDetailLedgerRequestDigest(book:string,roundId:string,operation:string,lease:string,
  planDigest:string,pauseDigest:string,stageIndex:number,itemId:string,body:string) {
  return hash(['MP348_B_DETAIL_LEDGER_POST_V1',book,roundId,operation,lease,planDigest,pauseDigest,stageIndex,itemId,':batchUpdate',body]);
}

export async function planScopedLedgerConfirmation(grid:ScopedLedgerGrid, sheetId:number, base:CarrierLedgerRow, nonce:string) {
  const {projection}=base;
  if (verifyCarrierLedgerSnapshot(grid,grid.rows,26,projection,base)) throw Error('SCOPED_LEDGER_CARRIER_ALREADY_PRESENT');
  const row=nextCarrierLedgerRow(grid,grid.rows,projection);
  const appending=row>grid.rows;
  if (row>5000||appending&&!grid.canAppend) throw Error('SCOPED_LEDGER_CARRIER_CAPACITY');
  const prior=grid.formula[row-1]??[], priorEffective=grid.effective[row-1]??[];
  const reservationMarker=appending?`MPL1_APPEND_${nonce}`:prior[25];
  if (typeof reservationMarker!=='string') throw Error('SCOPED_LEDGER_CARRIER_MARKER');
  if (!appending) {
    const templates=ledgerCarrierFormulas(projection,row);
    if (!new RegExp(`^MPL1_EMPTY_${row}_[a-f0-9]{32}$`).test(reservationMarker) || priorEffective[25]!==reservationMarker ||
      Object.entries(templates).some(([column,value])=>prior[Number(column)]!==value || !blank(priorEffective[Number(column)])) ||
      Array.from({length:25},(_,column)=>column).some(column=>!Object.hasOwn(templates,column) &&
        (!blank(prior[column])||!blank(priorEffective[column])))) throw Error('SCOPED_LEDGER_CARRIER_MARKER');
  }
  const marker=`LWC_${nonce}`,payload=encodeLedgerCarrier({...base,writeMarker:marker});
  const coordinates:LedgerEvidenceCoordinates={sheetId,row,beforeRows:grid.rows,projection,kind:'CONFIRM',mode:appending?'APPEND':'REPLACE'};
  const request=scopedLedgerConfirmationRequest(coordinates,payload,reservationMarker);
  const requestBody=JSON.stringify({requests:[request]});
  const [beforeDigest,gridDigest,payloadDigest]=await Promise.all([
    ledgerBeforeDigest(grid,coordinates),
    scopedLedgerGridDigest(coordinates,grid),
    ledgerPayloadDigest(payload,'CONFIRM'),
  ]);
  return {request,requestBody,coordinates,reservationMarker,marker,beforeDigest,gridDigest,payloadDigest};
}
