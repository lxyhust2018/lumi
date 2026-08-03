export type ParsedAnnotationInputPart = {
  key: string;
  value: unknown;
};

export type ParsedAnnotationBatchRow = {
  rowIndex: number;
  questionId: string;
  modelId: string;
  rawData: Record<string, unknown>;
  inputParts: ParsedAnnotationInputPart[];
  output?: unknown;
  groundTruth?: unknown;
  metadata?: Record<string, unknown>;
};

export type ParsedAnnotationBatchQuestion = {
  questionId: string;
  questionText?: string;
};

export type ParseAnnotationExcelWarning = {
  rowIndex?: number;
  code: string;
  message: string;
};

export type ParseAnnotationExcelResult = {
  sheetName: string;
  originalColumns: string[];
  rows: ParsedAnnotationBatchRow[];
  questions: ParsedAnnotationBatchQuestion[];
  warnings: ParseAnnotationExcelWarning[];
};
