import { parse } from "csv-parse/sync";
import { createHash, randomUUID } from "crypto";
import ExcelJS from "exceljs";

import type { TraceImportError, TraceImportWarning } from "../schema";
import { IMPORT_METADATA_COLUMN_ORDER_KEY } from "../lib/metadataColumnOrder";

/** Minimum columns required for each row to import. All other columns are optional. */
const CORE_REQUIRED_COLUMNS = ["session_id", "turn", "model", "content"] as const;

/** Columns mapped to native trace fields instead of metadata. */
const NATIVE_TRACE_COLUMNS = [
  "trace_id",
  "timestamp",
  "name",
  "user_id",
  "tags",
] as const;

/** Columns mapped to trace input/output — excluded from metadata. */
const INPUT_OUTPUT_COLUMNS = ["think", "content"] as const;

const isPromptColumn = (column: string): boolean =>
  /^prompt/i.test(column.trim());

const isMetadataExcludedColumn = (column: string): boolean =>
  NATIVE_TRACE_COLUMNS.includes(
    column as (typeof NATIVE_TRACE_COLUMNS)[number],
  ) ||
  CORE_REQUIRED_COLUMNS.includes(
    column as (typeof CORE_REQUIRED_COLUMNS)[number],
  ) ||
  INPUT_OUTPUT_COLUMNS.includes(
    column as (typeof INPUT_OUTPUT_COLUMNS)[number],
  ) ||
  isPromptColumn(column) ||
  column === "session";

const extractPromptColumnOrder = (column: string): number => {
  const match = column.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : 0;
};

const getPromptColumns = (headers: string[]): string[] =>
  headers
    .filter(isPromptColumn)
    .sort((left, right) => {
      const orderDiff =
        extractPromptColumnOrder(left) - extractPromptColumnOrder(right);
      return orderDiff !== 0 ? orderDiff : left.localeCompare(right);
    });

const normalizeImportRecord = (
  record: Record<string, string>,
): Record<string, string> => {
  const normalized = { ...record };
  if (!normalized.manual_label2?.trim() && normalized.manual_label_2?.trim()) {
    normalized.manual_label2 = normalized.manual_label_2;
  }
  if (!normalized.session_id?.trim() && normalized.session?.trim()) {
    normalized.session_id = normalized.session;
  }
  return normalized;
};

const buildMetadataFromRecord = (
  record: Record<string, string>,
  {
    sessionId,
    turn,
    model,
    rowIndex,
    fileName,
    headers,
  }: {
    sessionId: string;
    turn: string;
    model: string;
    rowIndex: number;
    fileName: string;
    headers: string[];
  },
): Record<string, string> => {
  const metadata: Record<string, string> = {};
  const columnOrder: string[] = [];

  for (const key of headers) {
    if (key === "session_id") {
      metadata.session_id = sessionId;
      columnOrder.push("session_id");
      continue;
    }
    if (key === "turn") {
      metadata.turn = turn;
      columnOrder.push("turn");
      continue;
    }
    if (key === "model") {
      metadata.model = model;
      columnOrder.push("model");
      continue;
    }
    if (isMetadataExcludedColumn(key)) continue;
    const value = record[key];
    if (value === undefined || value === null) continue;
    metadata[key] = String(value);
    columnOrder.push(key);
  }

  if (!metadata.session_id && sessionId) {
    metadata.session_id = sessionId;
    columnOrder.unshift("session_id");
  }
  if (!metadata.turn && turn) {
    metadata.turn = turn;
    columnOrder.unshift("turn");
  }
  if (!metadata.model && model) {
    metadata.model = model;
    columnOrder.unshift("model");
  }

  metadata.source = "manual_trace_import";
  metadata.import_file_name = fileName;
  metadata.import_row_index = String(rowIndex);
  metadata[IMPORT_METADATA_COLUMN_ORDER_KEY] = JSON.stringify(columnOrder);

  return metadata;
};

export type ParsedTraceImportRow = {
  rowIndex: number;
  traceId: string;
  timestamp: string;
  name?: string;
  userId?: string;
  sessionId: string;
  turn: string;
  model: string;
  input: unknown;
  output: unknown;
  tags: string[];
  metadata: Record<string, string>;
};

export type ParsedTraceImportFile = {
  rows: ParsedTraceImportRow[];
  totalRows: number;
  errors: TraceImportError[];
  warnings: TraceImportWarning[];
};

const normalizeHeader = (value: string) => value.trim();

const stripDataUrlPrefix = (fileBase64: string) => {
  const commaIndex = fileBase64.indexOf(",");
  return commaIndex >= 0 ? fileBase64.slice(commaIndex + 1) : fileBase64;
};

const normalizeTimestamp = (value?: string): string => {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return new Date().toISOString();

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return new Date().toISOString();
  return date.toISOString();
};

const parseTags = (value?: string): string[] => {
  if (!value) return ["manual-import"];
  const trimmed = value.trim();
  if (!trimmed) return ["manual-import"];

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return Array.from(
        new Set([
          "manual-import",
          ...parsed.map((item) => String(item).trim()).filter(Boolean),
        ]),
      );
    }
  } catch {
    // Fallback to comma-separated parsing below.
  }

  return Array.from(
    new Set([
      "manual-import",
      ...trimmed
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ]),
  );
};

const buildDeterministicTraceId = (row: {
  sessionId: string;
  turn: string;
  model: string;
}) => {
  const hash = createHash("sha256")
    .update(`${row.sessionId}|${row.turn}|${row.model}`)
    .digest("hex")
    .slice(0, 32);
  return `trace-import-${hash}`;
};

const buildPromptInput = (
  record: Record<string, string>,
  promptColumns: string[],
): Record<string, string> => {
  const input: Record<string, string> = {};
  for (const column of promptColumns) {
    input[column] = record[column] ?? "";
  }
  return input;
};

const buildModelOutput = (record: Record<string, string>) => ({
  think: record.think ?? "",
  content: record.content ?? "",
});

const normalizeCellValue = (value: ExcelJS.CellValue): string => {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) {
      return normalizeCellValue(value.result as ExcelJS.CellValue);
    }
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("");
    }
    if ("hyperlink" in value && "text" in value) return String(value.text);
    return JSON.stringify(value);
  }
  return String(value);
};

const parseCsvRecords = (buffer: Buffer): Record<string, string>[] => {
  const csvText = buffer.toString("utf8");
  return parse(csvText, {
    bom: true,
    columns: (headers: string[]) => headers.map(normalizeHeader),
    skip_empty_lines: true,
    trim: true,
  }) as Record<string, string>[];
};

const parseXlsxRecords = async (buffer: Buffer): Promise<Record<string, string>[]> => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error("XLSX file has no sheets.");

  const headerRow = worksheet.getRow(1);
  const headerValues = (headerRow.values ?? []) as unknown as ExcelJS.CellValue[];
  const headers = headerValues
    .slice(1)
    .map((value) => normalizeHeader(normalizeCellValue(value)))
    .filter(Boolean);

  if (headers.length === 0) {
    throw new Error("XLSX file has no header row.");
  }

  const records: Record<string, string>[] = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = normalizeCellValue(row.getCell(index + 1).value).trim();
    });

    if (Object.values(record).every((value) => value === "")) return;
    records.push(record);
  });

  return records;
};

export const parseTraceImportCsv = async ({
  fileBase64,
  fileName,
  idStrategy,
  format,
}: {
  fileBase64: string;
  fileName: string;
  idStrategy: "uuid" | "deterministic";
  format: "csv" | "xlsx";
}): Promise<ParsedTraceImportFile> => {
  const fileBuffer = Buffer.from(stripDataUrlPrefix(fileBase64), "base64");

  const warnings: TraceImportWarning[] = [];
  const errors: TraceImportError[] = [];

  let records: Record<string, string>[];
  try {
    const looksLikeXlsx = fileBuffer[0] === 0x50 && fileBuffer[1] === 0x4b;
    if (format === "csv" && looksLikeXlsx) {
      throw new Error(
        "Uploaded file appears to be an XLSX file. Please keep the .xlsx extension or upload a real CSV file.",
      );
    }
    records =
      format === "xlsx"
        ? await parseXlsxRecords(fileBuffer)
        : parseCsvRecords(fileBuffer);
  } catch (error) {
    throw new Error(
      `Failed to parse ${format.toUpperCase()} file: ${
        error instanceof Error ? error.message : "unknown parser error"
      }`,
    );
  }

  if (records.length === 0) {
    throw new Error("Import file is empty.");
  }

  const headers = Object.keys(records[0] ?? {});
  const missingColumns = CORE_REQUIRED_COLUMNS.filter((column) => {
    if (column === "session_id" && headers.includes("session")) return false;
    return !headers.includes(column);
  });
  if (missingColumns.length > 0) {
    throw new Error(
      `Import file is missing required column(s): ${missingColumns.join(", ")}.`,
    );
  }

  const promptColumns = getPromptColumns(headers);
  const rows: ParsedTraceImportRow[] = [];

  records.forEach((rawRecord, index) => {
    const record = normalizeImportRecord(rawRecord);
    const rowIndex = index + 2; // CSV row number; row 1 is header.
    const sessionId = (record.session_id ?? record.session ?? "").trim();
    const turn = (record.turn ?? "").trim();
    const model = (record.model ?? "").trim();
    const content = (record.content ?? "").trim();

    const rowErrors: string[] = [];
    if (!sessionId) rowErrors.push("session_id is required");
    if (!turn) rowErrors.push("turn is required");
    if (!model) rowErrors.push("model is required");
    if (!content) rowErrors.push("content is required");

    if (rowErrors.length > 0) {
      errors.push({ rowIndex, message: rowErrors.join("; ") });
      return;
    }

    const timestamp = normalizeTimestamp(record.timestamp);
    const input = buildPromptInput(record, promptColumns);
    const output = buildModelOutput(record);
    const metadata = buildMetadataFromRecord(record, {
      sessionId,
      turn,
      model,
      rowIndex,
      fileName,
      headers,
    });

    const traceId = (record.trace_id ?? "").trim()
      ? (record.trace_id ?? "").trim()
      : idStrategy === "uuid"
        ? randomUUID()
        : buildDeterministicTraceId({ sessionId, turn, model });

    rows.push({
      rowIndex,
      traceId,
      timestamp,
      name:
        (record.name ?? "").trim() ||
        `${sessionId}-turn-${turn}-${model}`.slice(0, 1000),
      userId: (record.user_id ?? "").trim() || undefined,
      sessionId,
      turn,
      model,
      input,
      output,
      tags: parseTags(record.tags),
      metadata,
    });
  });

  if (errors.length > 0) {
    warnings.push({
      message: `${errors.length} row(s) were skipped due to validation errors.`,
    });
  }

  if (!headers.includes("timestamp")) {
    warnings.push({
      message:
        "Import file does not contain timestamp. Import time is used as trace timestamp.",
    });
  }

  return {
    rows,
    totalRows: records.length,
    errors,
    warnings,
  };
};
