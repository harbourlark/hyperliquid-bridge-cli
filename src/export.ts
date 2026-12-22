import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { escapeCsvCell } from './format.js';

export type ExportFormat = 'csv' | 'json' | 'jsonl';

export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'json', 'jsonl'];

export function parseExportFormat(raw: string | undefined): ExportFormat | undefined {
  if (raw === undefined) return undefined;
  const normalised = raw.trim().toLowerCase();
  if ((EXPORT_FORMATS as readonly string[]).includes(normalised)) {
    return normalised as ExportFormat;
  }
  if (normalised === 'ndjson') return 'jsonl';
  throw new Error(`Invalid --format value: "${raw}". Expected one of: csv, json, jsonl.`);
}

/** Picks the export format from --format, otherwise from the file extension, otherwise JSON. */
export function resolveExportFormat(filePath: string, explicit?: ExportFormat): ExportFormat {
  if (explicit) return explicit;
  const ext = extname(filePath).toLowerCase();
  if (ext === '.csv') return 'csv';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  return 'json';
}

export type ExportRow = Record<string, unknown>;

export function rowsToCsv(rows: ExportRow[], columns: string[]): string {
  const lines = [columns.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(
      columns
        .map((col) => {
          const v = row[col];
          return escapeCsvCell(v !== null && typeof v === 'object' ? JSON.stringify(v) : (v as string | number | boolean | null | undefined));
        })
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}

export function rowsToJsonl(rows: ExportRow[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : '');
}

export function serialiseExport(
  rows: ExportRow[],
  format: ExportFormat,
  columns: string[],
  jsonDocument?: unknown,
): string {
  switch (format) {
    case 'csv':
      return rowsToCsv(rows, columns);
    case 'jsonl':
      return rowsToJsonl(rows);
    case 'json':
      return JSON.stringify(jsonDocument ?? rows, null, 2) + '\n';
  }
}

export interface ExportPayload {
  rows: ExportRow[];
  columns: string[];
  document?: unknown;
}

/** Writes an export to --out and returns a short status line. */
export function writeExport(filePath: string, payload: ExportPayload, explicitFormat?: ExportFormat): string {
  const format = resolveExportFormat(filePath, explicitFormat);
  const contents = serialiseExport(payload.rows, format, payload.columns, payload.document);
  const absolute = resolve(filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents, 'utf8');
  const count = payload.rows.length;
  return `Exported ${count} ${count === 1 ? 'row' : 'rows'} as ${format.toUpperCase()} to ${absolute}`;
}
