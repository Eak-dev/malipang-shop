import type { Env } from '../types';

// The report upgrade and the display-name change can be enabled separately.
export function requiresTypedReports(env: Pick<Env,'DAILY_REPORT_2027'|'DAILY_TAB_MAPPING'>) {
  return env.DAILY_REPORT_2027!==undefined || env.DAILY_TAB_MAPPING!==undefined;
}

type Location = {sheetName:string; sheetId:number; row:number; column:number};
type LedgerGroup = { entries: Location[]; layout2027?: string };
type Digest = (text:string)=>Promise<string>;

const cashSheet = '34_OWNER_DAILY_CASH';
const closeSheet = '04_OWNER_MONTH_CLOSE';
const gate = 'OR($B$2="2026-11",$B$2="2026-12",LEFT($B$2,4)="2027")';
const baseGate = 'OR($B$2="2026-11",$B$2="2026-12")';
const date = 'IF(ISNUMBER($C$2),DATE(YEAR($C$2),MONTH($C$2),1),DATEVALUE($C$2&"-01"))';
const wrapper = '=IF(AND('+date+'>=DATE(2027,1,1),'+date+'>TODAY()),"",';
function fail():never { throw Error('REPORT_2027_LAYOUT_UNVERIFIED'); }

function target(e:Location) {
  return (e.sheetName===cashSheet && e.row>=46 && e.row<=76 && [2,3,4,6].includes(e.column))
    || (e.sheetName===closeSheet && e.row===19 && e.column===2);
}

// This separate, read-only release pin never modifies the historical D1 manifest.
export function bindLayout(env: Pick<Env,'GOOGLE_SPREADSHEET_ID'|'DAILY_REPORT_2027'>,
                           manifest:string, groups: LedgerGroup[]) {
  if(env.DAILY_REPORT_2027===undefined) return;
  let p:unknown;
  try {p=JSON.parse(env.DAILY_REPORT_2027);} catch {return fail();}
  if(!p || typeof p!=='object' || !('book' in p) || p.book!==env.GOOGLE_SPREADSHEET_ID ||
      !('manifest' in p) || p.manifest!==manifest || !('layout' in p) ||
      typeof p.layout!=='string' || !/^[0-9a-f]{64}$/.test(p.layout)) return fail();
  const all=groups.flatMap(g=>g.entries);
  if(all.length!==276 || all.filter(target).length!==125) return fail();
  for(const group of groups) group.layout2027=p.layout;
}

// Verify the exact current formulas and the historical formulas they were derived from.
// Entries outside the named coordinates pass through the original verifier unchanged.
export async function validateLayout(groups:readonly LedgerGroup[], values:unknown[][][],
                                     digest:Digest) {
  const pin=groups[0]?.layout2027;
  if(!pin) return;
  const records:Array<[number,number,number,string]>=[];
  for(const [i,g] of groups.entries()) {
    if(g.layout2027!==pin) return fail();
    const top=Math.min(...g.entries.map(e=>e.row));
    const left=Math.min(...g.entries.map(e=>e.column));
    for(const e of g.entries.filter(target)) {
      const v=values[i]?.[e.row-top]?.[e.column-left];
      if(typeof v!=='string' || !v.startsWith('=')) return fail();
      records.push([e.sheetId,e.row,e.column,v]);
    }
  }
  records.sort((a,b)=>a[0]-b[0] || a[1]-b[1] || a[2]-b[2]);
  if(records.length!==125 || await digest(JSON.stringify(records))!==pin) return fail();
}

export function parentFormula(group:LedgerGroup, e:Location, v:unknown):unknown {
  if(!group.layout2027 || !target(e)) return v;
  if(typeof v!=='string') return fail();
  if(e.sheetName===cashSheet) {
    if(v.split(gate).length!==4) return fail();
    return v.replaceAll(gate,baseGate);
  }
  if(!v.startsWith(wrapper)||!v.endsWith(')')) return fail();
  return '='+v.slice(wrapper.length,-1);
}
