import ExcelJS from "exceljs";

import {
  buildExportHeaders,
  HUMAN_ANNOTATION_UPLOAD_COLUMNS,
  HUMAN_ANNOTATION_UPLOAD_REQUIRED_COLUMNS,
} from "@/src/features/annotation-queues/lib/humanAnnotationColumns";

export type ParsedHumanAnnotationRow = {
  rowIndex: number;
  values: Record<string, string>;
};

export type ParsedHumanAnnotationFile = {
  rows: ParsedHumanAnnotationRow[];
  totalRows: number;
  errors: { rowIndex: number; message: string }[];
};

const stripDataUrlPrefix = (fileBase64: string) => {
  const commaIndex = fileBase64.indexOf(",");
  return commaIndex >= 0 ? fileBase64.slice(commaIndex + 1) : fileBase64;
};

const normalizeCellValue = (value: ExcelJS.CellValue): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "text" in value && value.text) {
    return String(value.text).trim();
  }
  if (typeof value === "object" && "result" in value && value.result) {
    return normalizeCellValue(value.result as ExcelJS.CellValue);
  }
  return String(value).trim();
};

export const parseHumanAnnotationUploadXlsx = async ({
  fileBase64,
}: {
  fileBase64: string;
}): Promise<ParsedHumanAnnotationFile> => {
  const buffer = Buffer.from(stripDataUrlPrefix(fileBase64), "base64");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new Error("Import file does not contain a worksheet.");
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    headers[colNumber - 1] = normalizeCellValue(cell.value);
  });

  const normalizedHeaders = headers.map((header) => header.trim());
  const missingColumns = HUMAN_ANNOTATION_UPLOAD_REQUIRED_COLUMNS.filter(
    (column) => {
      if (column === "session_id" && normalizedHeaders.includes("session")) {
        return false;
      }
      return !normalizedHeaders.includes(column);
    },
  );
  if (missingColumns.length > 0) {
    throw new Error(
      `Import file is missing required column(s): ${missingColumns.join(", ")}.`,
    );
  }

  const rows: ParsedHumanAnnotationRow[] = [];
  const errors: { rowIndex: number; message: string }[] = [];

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;

    const values: Record<string, string> = {};
    for (const col of HUMAN_ANNOTATION_UPLOAD_COLUMNS) {
      values[col] = "";
    }

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const header = normalizedHeaders[colNumber - 1];
      if (!header) return;
      values[header] = normalizeCellValue(cell.value);
    });

    if (!values.session_id?.trim() && values.session?.trim()) {
      values.session_id = values.session;
    }

    rows.push({ rowIndex: rowNumber, values });
  });

  if (rows.length === 0) {
    throw new Error("Import file does not contain any data rows.");
  }

  return {
    rows,
    totalRows: rows.length,
    errors,
  };
};

export const buildHumanAnnotationExportXlsx = async ({
  headers,
  rows,
}: {
  headers: string[];
  rows: Record<string, string>[];
}) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Human Annotation");

  sheet.columns = headers.map((col) => ({
    header: col,
    key: col,
    width: Math.max(col.length + 2, 18),
  }));

  for (const row of rows) {
    sheet.addRow(
      Object.fromEntries(headers.map((col) => [col, row[col] ?? ""])),
    );
  }

  return workbook.xlsx.writeBuffer();
};

export const formatHumanAnnotationExportFileName = ({
  targetModel,
  benchmarkModel,
}: {
  targetModel: string;
  benchmarkModel: string;
}) => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${targetModel}_vs_${benchmarkModel}_${stamp}.xlsx`;
};

/** @deprecated Use parseHumanAnnotationUploadXlsx */
export const parseHumanAnnotationXlsx = parseHumanAnnotationUploadXlsx;

/** @deprecated Use buildHumanAnnotationExportXlsx */
export const buildHumanAnnotationXlsx = async (
  rows: Record<string, string>[],
) => {
  const headers =
    rows.length > 0 ? Object.keys(rows[0] ?? {}) : buildExportHeaders("model1", "model2");
  return buildHumanAnnotationExportXlsx({ headers, rows });
};
