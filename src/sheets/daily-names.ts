import type { Env } from '../types';

// Keep logical sheet identities used in D1 records, static templates and prior proofs.
// A deployment may opt into new display names for exactly one book. No fallback writes.
type Scope = Pick<Env, 'SHEET_EXPENSE_DAILY' | 'CONTINUOUS_DAILY_SHEET' |
  'CONTINUOUS_DAILY_SHEET_ID' | 'GOOGLE_SPREADSHEET_ID' | 'DAILY_TAB_MAPPING'>;
type Tab = { id: number; logical: string; title: string };
type Dict = Record<string, unknown>;
function object(x: unknown): x is Dict {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
function fail(): never { throw Error('DAILY_TAB_IDENTITY_UNVERIFIED'); }
function decode(env: Scope): Tab[] {
  if (env.DAILY_TAB_MAPPING === undefined) return [];
  let p: unknown;
  try { p = JSON.parse(env.DAILY_TAB_MAPPING); } catch { return fail(); }
  if (!object(p) || !env.GOOGLE_SPREADSHEET_ID || p.book !== env.GOOGLE_SPREADSHEET_ID) return fail();
  function parse(x: unknown, logical?: string): Tab {
    if (!object(x) || typeof x.id !== 'number' || !Number.isSafeInteger(x.id) || x.id < 0 ||
        !logical || typeof x.title !== 'string' || !/^[\p{L}\p{M}\p{N}_]{1,100}$/u.test(x.title)) return fail();
    return { id: x.id, title: x.title, logical };
  }
  const current = parse(p.current, env.CONTINUOUS_DAILY_SHEET);
  const archive = parse(p.archive, env.SHEET_EXPENSE_DAILY);
  if (String(current.id) !== env.CONTINUOUS_DAILY_SHEET_ID || archive.id === current.id ||
      new Set([archive.title, current.title, archive.logical, current.logical].map(t => t.toLowerCase())).size !== 4) return fail();
  const reserved = new Set([current.title.toLowerCase(),archive.title.toLowerCase()]);
  for (const [key,value] of Object.entries(env)) {
    if (/^(SHEET_.+|CONTINUOUS_(RAW|DETAIL|PUBLICATION)_SHEET)$/.test(key) &&
        typeof value==='string' && reserved.has(value.trim().toLowerCase())) return fail();
    if (/^CONTINUOUS_(RAW|DETAIL|PUBLICATION)_SHEET_ID$/.test(key) &&
        (value===String(current.id) || value===String(archive.id))) return fail();
  }
  return [current, archive];
}
export function dailyNames(env: Scope) {
  const book=env.GOOGLE_SPREADSHEET_ID, mapping=env.DAILY_TAB_MAPPING;
  const logical=env.CONTINUOUS_DAILY_SHEET, id=env.CONTINUOUS_DAILY_SHEET_ID;
  const archive=env.SHEET_EXPENSE_DAILY;
  function assertStable() {
    if (mapping!==env.DAILY_TAB_MAPPING || (mapping!==undefined &&
         (book!==env.GOOGLE_SPREADSHEET_ID || archive!==env.SHEET_EXPENSE_DAILY ||
          logical!==env.CONTINUOUS_DAILY_SHEET || id!==env.CONTINUOUS_DAILY_SHEET_ID))) fail();
  }
  const tabs = decode(env);
  const reserved = new Set(tabs.flatMap(t=>[t.title.toLowerCase(),t.logical.toLowerCase()]));
  const from = new Map(tabs.map(t => [t.logical, t.title]));
  const to = new Map(tabs.map(t => [t.title, t.logical]));
  function range(value: string): string {
    if (!tabs.length) return value;
    const boundary = value.lastIndexOf('!');
    const name = boundary === -1 ? value : value.slice(0, boundary);
    const raw = name.startsWith("'") && name.endsWith("'") ? name.slice(1,-1).replaceAll("''","'") : name;
    const title = from.get(raw);
    return title ? "'" + title + "'" + value.slice(name.length) : value;
  }
  // Preserve quoted string constants, including escaped quotes and receipt text.
  function formula(v: unknown, map: Map<string,string>): unknown {
    if (!tabs.length || typeof v !== 'string' || !v.startsWith('=') || !v.includes('!')) return v;
    return v.replace(/"(?:[^"]|"")*"|'((?:[^']|'')+)'!|([\p{L}\p{M}\p{N}_]+)!/gu,
      (token: string, quoted?: string, unquoted?: string) => {
        const name = quoted?.replaceAll("''","'") ?? unquoted;
        if (name && map===to && reserved.has(name.toLowerCase()) && !to.has(name)) return fail();
        const replacement = name && map.get(name);
        return replacement ? "'" + replacement.replaceAll("'","''") + "'!" : token;
      });
  }
  // Only visit typed formula fields. Never touch stringValue, notes or RAW values.
  function cell(v: unknown, map: Map<string,string>) {
    if (object(v) && object(v.userEnteredValue) && 'formulaValue' in v.userEnteredValue)
      v.userEnteredValue.formulaValue = formula(v.userEnteredValue.formulaValue, map);
  }
  function rows(data: unknown, map: Map<string,string>) {
    if (Array.isArray(data)) for (const row of data)
      if (object(row) && Array.isArray(row.values)) for (const v of row.values) cell(v, map);
  }
  function formulas<T>(matrix: T, formulaMask?: readonly (readonly boolean[])[]): T {
    if (tabs.length && Array.isArray(matrix) && formulaMask) for (let r=0; r<matrix.length; r++) {
      const row = matrix[r], mask = formulaMask[r];
      if (Array.isArray(row) && mask) for (let i=0; i<row.length; i++)
        if (mask[i] === true) row[i] = formula(row[i],to);
    }
    return matrix;
  }
  function metadata<T>(payload: T, fullInventory=false): T {
    assertStable();
    if (!tabs.length) return payload;
    if (!object(payload) || !Array.isArray(payload.sheets)) return fail();
    if ('spreadsheetId' in payload && payload.spreadsheetId !== env.GOOGLE_SPREADSHEET_ID) return fail();
    const seen = new Set<number>();
    for (const sheet of payload.sheets) {
      if (!object(sheet) || !object(sheet.properties)) return fail();
      const p = sheet.properties;
      for (const t of tabs) {
        const label=typeof p.title==='string' ? p.title.toLowerCase() : '';
        if (p.sheetId !== t.id && label !== t.title.toLowerCase() && label !== t.logical.toLowerCase()) continue;
        if (p.sheetId !== t.id || p.title !== t.title || seen.has(t.id)) return fail();
        seen.add(t.id);
        p.title = t.logical;
      }
      if (Array.isArray(sheet.data)) for (const grid of sheet.data) if (object(grid)) rows(grid.rowData,to);
    }
    if (fullInventory && seen.size!==tabs.length) return fail();
    return payload;
  }
  function request(path: string, init: RequestInit): [string, RequestInit] {
    if (!tabs.length) return [path, init];
    const pos = path.indexOf('?');
    let endpoint = pos < 0 ? path : path.slice(0,pos);
    let tail = path.slice(endpoint.length);
    if (endpoint.startsWith('/values/')) {
      const raw = decodeURIComponent(endpoint.slice(8));
      if (range(raw) !== raw) endpoint = '/values/' + encodeURIComponent(range(raw));
    }
    if (tail.includes('ranges=')) {
      const params = new URLSearchParams(tail);
      const ranges = params.getAll('ranges');
      params.delete('ranges');
      for (const item of ranges) params.append('ranges',range(item));
      tail = '?' + params.toString();
    }
    if (typeof init.body === 'string') {
      const body = JSON.parse(init.body) as Dict;
      if (Array.isArray(body.ranges)) body.ranges = body.ranges.map(range);
      if (Array.isArray(body.data)) for (const block of body.data) {
        if (!object(block)) return fail();
        if (typeof block.range === 'string') block.range = range(block.range);
        if (body.valueInputOption === 'USER_ENTERED' && Array.isArray(block.values))
          for (const row of block.values) if (Array.isArray(row))
            for (let i=0; i<row.length; i++) row[i] = formula(row[i],from);
      }
      if (Array.isArray(body.requests)) for (const r of body.requests) {
        if (!object(r)) return fail();
        if (object(r.updateCells)) rows(r.updateCells.rows,from);
        if (object(r.appendCells)) rows(r.appendCells.rows,from);
        if (object(r.repeatCell)) cell(r.repeatCell.cell,from);
        if (object(r.addSheet) && object(r.addSheet.properties)) {
          const p=r.addSheet.properties;
          if (reserved.has(String(p.title).toLowerCase()) || tabs.some(t=>t.id===p.sheetId)) return fail();
        }
        const f = r.findReplace;
        if (object(f) && f.includeFormulas === true) {
          f.find = formula(f.find,from);
          f.replacement = formula(f.replacement,from);
        }
      }
      init = {...init,body:JSON.stringify(body)};
    }
    return [endpoint+tail,init];
  }
  return {range,request,metadata,formulas,assertStable};
}
