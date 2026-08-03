import ExcelJS from "exceljs";
import type {
  ParsedAnnotationBatchQuestion,
  ParsedAnnotationBatchRow,
  ParseAnnotationExcelResult,
  ParseAnnotationExcelWarning,
} from "@/src/features/annotation-batches/types";

const QUESTION_ID_ALIASES = [
  "question_id",
  "questionid",
  "题号id",
  "题号",
  "session",
  "session_id",
  "sessionid",
];
const MODEL_ID_ALIASES = [
  "model_id",
  "modelid",
  "模型id",
  "模型",
  "model",
];
const TURN_ALIASES = ["turn", "turn_id", "turnid", "轮次", "多轮轮次"];
const QUESTION_TEXT_ALIASES = [
  "question",
  "question_text",
  "questiontext",
  "题目",
  "题干",
];
const OUTPUT_ALIASES = [
  "content",
  "模型回答",
  "output",
  "response",
  "answer",
  "model_output",
  "prediction",
  "输出",
  "回答",
  "think",
  "思考过程",
];
const GROUND_TRUTH_ALIASES = [
  "ground_truth",
  "groundtruth",
  "expected_output",
  "expectedoutput",
  "reference_answer",
  "referenceanswer",
  "标准答案",
  "参考答案",
  "gt",
];

const normalizeHeader = (header: string) =>
  header.trim().toLowerCase().replace(/[\s\-]/g, "_");

// Iterate aliases in priority order so the most meaningful column wins when
// multiple aliases match (e.g. "content" should win over "think" for output).
const findColumn = (headers: string[], aliases: string[]) => {
  for (const alias of aliases) {
    const normalized = normalizeHeader(alias);
    const found = headers.find((header) => normalizeHeader(header) === normalized);
    if (found) return found;
  }
  return undefined;
};

const getPromptIndex = (header: string) => {
  const match = /^prompt(\d+)$/i.exec(header.trim());
  return match ? Number(match[1]) : null;
};

const normalizeCellValue = (value: ExcelJS.CellValue): unknown => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) return normalizeCellValue(value.result as ExcelJS.CellValue);
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("");
    }
    if ("hyperlink" in value && "text" in value) return value.text;
    return JSON.parse(JSON.stringify(value));
  }
  return value;
};

const isBlank = (value: unknown) =>
  value == null || (typeof value === "string" && value.trim() === "");

const parseJsonIfPossible = (value: unknown) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
};

export class AnnotationExcelParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnnotationExcelParseError";
  }
}

export async function parseAnnotationExcel(
  buffer: Buffer,
): Promise<ParseAnnotationExcelResult> {
  const workbook = new ExcelJS.Workbook();
  // Cast around an exceljs/Node typings interop: the runtime accepts a Node
  // Buffer, but the TS overload expects exceljs's own Buffer generic.
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new AnnotationExcelParseError("Excel file has no sheets.");

  const headerRow = worksheet.getRow(1);
  const headerValues = (headerRow.values ?? []) as unknown as ExcelJS.CellValue[];
  const originalColumns = headerValues
    .slice(1)
    .map((value) => String(normalizeCellValue(value) ?? "").trim())
    .filter(Boolean);

  if (originalColumns.length === 0) {
    throw new AnnotationExcelParseError("Excel file has no header row.");
  }

  const questionIdColumn = findColumn(originalColumns, QUESTION_ID_ALIASES);
  const modelIdColumn = findColumn(originalColumns, MODEL_ID_ALIASES);
  const turnColumn = findColumn(originalColumns, TURN_ALIASES);
  const questionTextColumn = findColumn(originalColumns, QUESTION_TEXT_ALIASES);
  const outputColumn = findColumn(originalColumns, OUTPUT_ALIASES);
  const groundTruthColumn = findColumn(originalColumns, GROUND_TRUTH_ALIASES);
  const promptColumns = originalColumns
    .map((header) => ({ header, index: getPromptIndex(header) }))
    .filter((entry): entry is { header: string; index: number } => entry.index !== null)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.header);

  if (!questionIdColumn) {
    throw new AnnotationExcelParseError("Missing required question_id column.");
  }
  if (!modelIdColumn) {
    throw new AnnotationExcelParseError("Missing required model_id column.");
  }

  const warnings: ParseAnnotationExcelWarning[] = [];
  const rows: ParsedAnnotationBatchRow[] = [];
  const questionMap = new Map<string, ParsedAnnotationBatchQuestion>();
  const seenQuestionModel = new Set<string>();

  // Some templates ship a second row with Chinese field descriptions
  // (e.g. "题号", "模型ID"). Detect and skip such description rows.
  const descriptionValueSet = new Set(
    [
      ...QUESTION_ID_ALIASES,
      ...MODEL_ID_ALIASES,
      ...TURN_ALIASES,
      ...QUESTION_TEXT_ALIASES,
      ...OUTPUT_ALIASES,
      ...GROUND_TRUTH_ALIASES,
    ].map(normalizeHeader),
  );
  const isDescriptionRow = (rawData: Record<string, unknown>) => {
    const questionValue = normalizeHeader(
      String(rawData[questionIdColumn] ?? "").trim(),
    );
    const modelValue = normalizeHeader(
      String(rawData[modelIdColumn] ?? "").trim(),
    );
    return (
      descriptionValueSet.has(questionValue) && descriptionValueSet.has(modelValue)
    );
  };

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const rawData: Record<string, unknown> = {};
    originalColumns.forEach((header, index) => {
      rawData[header] = normalizeCellValue(row.getCell(index + 1).value);
    });

    if (Object.values(rawData).every(isBlank)) return;
    if (isDescriptionRow(rawData)) return;

    const sessionValue = String(rawData[questionIdColumn] ?? "").trim();
    const modelId = String(rawData[modelIdColumn] ?? "").trim();
    const turnValue = turnColumn
      ? String(rawData[turnColumn] ?? "").trim()
      : "";

    if (!sessionValue || !modelId) {
      warnings.push({
        rowIndex: rowNumber,
        code: "missing_required_value",
        message: "Row skipped because question_id or model_id is empty.",
      });
      return;
    }

    const questionId = turnValue ? `${sessionValue}#${turnValue}` : sessionValue;

    const duplicateKey = `${questionId}\u0000${modelId}`;
    if (seenQuestionModel.has(duplicateKey)) {
      throw new AnnotationExcelParseError(
        `Duplicate question/model pair at row ${rowNumber}: ${questionId} / ${modelId}`,
      );
    }
    seenQuestionModel.add(duplicateKey);

    const inputParts = promptColumns
      .map((key) => ({ key, value: rawData[key] }))
      .filter((part) => !isBlank(part.value));

    const output = outputColumn ? parseJsonIfPossible(rawData[outputColumn]) : undefined;
    const groundTruth = groundTruthColumn
      ? parseJsonIfPossible(rawData[groundTruthColumn])
      : undefined;

    const metadata = Object.fromEntries(
      originalColumns
        .filter(
          (column) =>
            column !== questionIdColumn &&
            column !== modelIdColumn &&
            column !== turnColumn &&
            column !== questionTextColumn &&
            column !== outputColumn &&
            column !== groundTruthColumn &&
            !promptColumns.includes(column),
        )
        .map((column) => [column, rawData[column]]),
    );

    const questionText = questionTextColumn
      ? String(rawData[questionTextColumn] ?? "").trim() || undefined
      : undefined;
    if (!questionMap.has(questionId)) {
      questionMap.set(questionId, { questionId, questionText });
    }

    rows.push({
      rowIndex: rowNumber,
      questionId,
      modelId,
      rawData,
      inputParts,
      output,
      groundTruth,
      metadata,
    });
  });

  if (rows.length === 0) {
    throw new AnnotationExcelParseError("Excel file has no valid data rows.");
  }

  return {
    sheetName: worksheet.name,
    originalColumns,
    rows,
    questions: [...questionMap.values()],
    warnings,
  };
}
