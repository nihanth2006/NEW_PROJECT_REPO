// Pure report helpers: date-range presets and Excel-compatible CSV generation. No network, no framework imports.
// Missing values (null/undefined) are exported as an empty cell, never as 0, so "zero" and "no data" stay distinct.

export type NewReportPreset = 'daily' | 'weekly' | 'monthly';
export type NewCsvCell = string | number | boolean | null | undefined;

function iso(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Inclusive [from, to] range ending on `today` (UTC date): daily = today, weekly = last 7 days, monthly = last 30 days. */
export function newReportRange(preset: NewReportPreset, today: Date = new Date()): { from: string; to: string } {
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const days = preset === 'daily' ? 0 : preset === 'weekly' ? 6 : 29;
  const start = new Date(end.getTime() - days * 86400000);
  return { from: iso(start), to: iso(end) };
}

function escapeCell(v: NewCsvCell): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Neutralise spreadsheet formula injection for text cells.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Builds a CSV document (UTF-8 BOM so Excel opens it correctly, CRLF line endings). */
export function newToCsv(headers: string[], rows: NewCsvCell[][]): string {
  const lines = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/** Flattens an object-array section (e.g. productSales) into a CSV; columns come from the union of keys in first-seen order. */
export function newRowsToCsv(rows: Array<Record<string, unknown>>): string {
  const headers: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!headers.includes(k)) headers.push(k);
  const cell = (v: unknown): NewCsvCell =>
    v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : (v as NewCsvCell);
  return newToCsv(headers, rows.map((r) => headers.map((h) => cell(r[h]))));
}

/** Two-column summary (metric, value) from a nested object, using dotted paths; arrays are skipped (export them separately). */
export function newSummaryToCsv(obj: Record<string, unknown>): string {
  const out: NewCsvCell[][] = [];
  const walk = (o: unknown, path: string) => {
    if (Array.isArray(o)) return;
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, path ? `${path}.${k}` : k);
    } else out.push([path, (o ?? null) as NewCsvCell]);
  };
  walk(obj, '');
  return newToCsv(['metric', 'value'], out);
}

/** Excel sheet names: max 31 chars, no []:*?/\\ characters, unique. */
export function newSafeSheetName(name: string, used: Set<string>): string {
  let base = (name || 'Sheet').replace(/[\[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) { n = `${base.slice(0, 28)} ${i++}`; }
  used.add(n.toLowerCase());
  return n;
}

/** Builds an .xlsx workbook (Uint8Array) from sheets. Missing values stay empty cells; text starting with = + - @ is stored as text, not a formula. */
export function newSheetsToXlsx(sheets: Array<{ name: string; headers: string[]; rows: NewCsvCell[][] }>): Uint8Array {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  for (const sh of sheets.length ? sheets : [{ name: 'Report', headers: ['No data'], rows: [] }]) {
    const aoa = [sh.headers, ...sh.rows.map((r) => r.map((c) => (c === undefined ? null : c)))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!') continue;
      const cell = ws[addr];
      if (cell && cell.t === 's') { cell.f = undefined; }
    }
    XLSX.utils.book_append_sheet(wb, ws, newSafeSheetName(sh.name, used));
  }
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

/** CSV for a sheet set: one CSV per sheet, separated by a blank line and a title row. */
export function newSheetsToCsv(sheets: Array<{ name: string; headers: string[]; rows: NewCsvCell[][] }>): string {
  return sheets.map((s) => `${escapeCell(s.name)}\r\n${newToCsv(s.headers, s.rows).replace(/^\uFEFF/, '')}`).join('\r\n');
}
