import ExcelJS from "exceljs";
import type { AnnotationBatchSelectedLabel } from "@/src/features/annotation-batches/schema";

export const ANNOTATION_EXPORT_COLUMNS = [
  "annotation_label_display",
  "annotation_labels_json",
  "annotation_comment",
  "annotation_user",
  "annotation_completed_at",
  "annotation_status",
] as const;

export type ExportAnnotationRow = {
  rawData: Record<string, unknown>;
  labels?: AnnotationBatchSelectedLabel[] | null;
  comment?: string | null;
  annotator?: string | null;
  completedAt?: Date | string | null;
  status?: string | null;
};

export const formatAnnotationLabel = (label: AnnotationBatchSelectedLabel) =>
  `${label.groupCode}：[${label.labelId}] ${label.labelName}`;

export const formatAnnotationLabels = (
  labels?: AnnotationBatchSelectedLabel[] | null,
) => (labels && labels.length > 0 ? labels.map(formatAnnotationLabel).join("; ") : "");

const formatCellValue = (value: unknown): string | number | boolean | null => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (["string", "number", "boolean"].includes(typeof value)) {
    return value as string | number | boolean;
  }
  return JSON.stringify(value);
};

export const buildExportRows = (
  originalColumns: string[],
  rows: ExportAnnotationRow[],
) => {
  const headers = [...originalColumns, ...ANNOTATION_EXPORT_COLUMNS];
  const data = rows.map((row) => [
    ...originalColumns.map((column) => formatCellValue(row.rawData[column])),
    formatAnnotationLabels(row.labels),
    row.labels?.length ? JSON.stringify(row.labels) : null,
    row.comment ?? null,
    row.annotator ?? null,
    row.completedAt instanceof Date
      ? row.completedAt.toISOString()
      : (row.completedAt ?? null),
    row.status ?? null,
  ]);
  return { headers, data };
};

export const buildAnnotationBatchCsv = (
  originalColumns: string[],
  rows: ExportAnnotationRow[],
) => {
  const { headers, data } = buildExportRows(originalColumns, rows);
  const escape = (value: unknown) => {
    const text = value == null ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers, ...data].map((row) => row.map(escape).join(",")).join("\n");
};

export const buildAnnotationBatchWorkbook = async (
  originalColumns: string[],
  rows: ExportAnnotationRow[],
  sheetName = "Annotation Results",
) => {
  const { headers, data } = buildExportRows(originalColumns, rows);
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(sheetName);
  worksheet.addRow(headers);
  data.forEach((row) => worksheet.addRow(row));
  worksheet.columns.forEach((column) => {
    column.width = Math.min(
      60,
      Math.max(
        12,
        ...((column.values ?? []) as unknown[]).map((value) =>
          value == null ? 0 : String(value).length,
        ),
      ),
    );
  });
  return workbook;
};
