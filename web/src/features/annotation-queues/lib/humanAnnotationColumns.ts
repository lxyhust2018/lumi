import type { TraceDomain } from "@langfuse/shared";
import {
  readBadExplanationFromMetadata,
  readGoodExplanationFromMetadata,
  resolveClassifyDcgScoreForExport,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";
import { LumiAnnotateMetadataKeys } from "@/src/features/annotation-queues/lib/lumiAnnotateScore";
import {
  classifyTraceModel,
  normalizeModelForMatching,
  type ModelGroupKey,
} from "../schema";

/** Long-format columns used when uploading per-model annotation rows. */
export const HUMAN_ANNOTATION_UPLOAD_COLUMNS = [
  "session_id",
  "turn",
  "model",
  "prompt1",
  "prompt2",
  "prompt3",
  "GT",
  "Rubric",
  "think",
  "content",
  "manual_label",
  "manual_label_2",
  "manual_score",
  "auto_label",
  "auto_score",
] as const;

export type HumanAnnotationUploadColumn =
  (typeof HUMAN_ANNOTATION_UPLOAD_COLUMNS)[number];

export const HUMAN_ANNOTATION_UPLOAD_REQUIRED_COLUMNS = [
  "session_id",
  "turn",
  "model",
] as const satisfies readonly HumanAnnotationUploadColumn[];

/** Fixed leading columns on comparison export files. */
export const HUMAN_ANNOTATION_EXPORT_BASE_COLUMNS = [
  "session_id",
  "turn",
  "prompt",
  "primary_type",
  "secondary_type",
  "task",
  "Capability",
  "level",
] as const;

export type ModelFieldSuffix =
  | "answer"
  | "DCG_score"
  | "bad_tags"
  | "good_tags"
  | "notes";

/** Fixed export column prefixes: target model → model1, benchmark → model2. */
export const HUMAN_ANNOTATION_EXPORT_MODEL1_PREFIX = "model1";
export const HUMAN_ANNOTATION_EXPORT_MODEL2_PREFIX = "model2";

const readMetadataString = (
  metadata: unknown,
  key: string,
): string => {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    if (typeof metadata === "string") {
      try {
        const parsed = JSON.parse(metadata) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return readMetadataString(parsed, key);
        }
      } catch {
        return "";
      }
    }
    return "";
  }
  const value = (metadata as Record<string, unknown>)[key];
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
};

export const normalizeModelColumnKey = (model: string): string => {
  const trimmed = model.trim();
  if (!trimmed) return "unknown";
  const group = classifyTraceModel(trimmed);
  if (group) return group;
  return trimmed.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64) || "unknown";
};

export const buildModelFieldColumn = (
  model: string,
  suffix: ModelFieldSuffix,
): string => `${normalizeModelColumnKey(model)}_${suffix}`;

export const buildFixedModelExportFieldColumn = (
  slot: "model1" | "model2",
  suffix: ModelFieldSuffix,
): string => `${slot}_${suffix}`;

export const buildGsbColumn = (
  _targetModel?: string,
  _benchmarkModel?: string,
): string => LumiAnnotateMetadataKeys.gsb;

export const buildGsbNoteColumn = (
  _targetModel?: string,
  _benchmarkModel?: string,
): string => LumiAnnotateMetadataKeys.gsbNote;

export const buildExportHeaders = (
  _targetModel?: string,
  _benchmarkModel?: string,
): string[] => {
  const modelSuffixes: ModelFieldSuffix[] = [
    "answer",
    "DCG_score",
    "bad_tags",
    "good_tags",
    "notes",
  ];

  return [
    ...HUMAN_ANNOTATION_EXPORT_BASE_COLUMNS,
    ...modelSuffixes.map((suffix) =>
      buildFixedModelExportFieldColumn(
        HUMAN_ANNOTATION_EXPORT_MODEL1_PREFIX,
        suffix,
      ),
    ),
    ...modelSuffixes.map((suffix) =>
      buildFixedModelExportFieldColumn(
        HUMAN_ANNOTATION_EXPORT_MODEL2_PREFIX,
        suffix,
      ),
    ),
    buildGsbColumn(),
    buildGsbNoteColumn(),
  ];
};

const extractPromptColumnOrder = (column: string): number => {
  const match = column.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : 0;
};

const isPromptKey = (key: string): boolean => /^prompt/i.test(key.trim());

const sortPromptKeys = (keys: string[]): string[] =>
  [...keys].sort((left, right) => {
    const orderDiff =
      extractPromptColumnOrder(left) - extractPromptColumnOrder(right);
    return orderDiff !== 0 ? orderDiff : left.localeCompare(right);
  });

const parseTraceInputRecord = (
  input: unknown,
): Record<string, unknown> | null => {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
};

const readPromptPartsFromRecord = (record: Record<string, unknown>): string[] =>
  sortPromptKeys(Object.keys(record).filter(isPromptKey)).map((key) => {
    const value = record[key];
    return typeof value === "string" ? value : "";
  });

export const combinePromptParts = (...parts: string[]): string =>
  parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");

/** Prompts live in trace metadata after human-annotation upload, or in trace.input after trace import. */
export const getTracePromptForExport = (trace: TraceDomain): string => {
  const fromMetadata = combinePromptParts(
    readMetadataString(trace.metadata, "prompt1"),
    readMetadataString(trace.metadata, "prompt2"),
    readMetadataString(trace.metadata, "prompt3"),
    readMetadataString(trace.metadata, "prompt4"),
  );
  if (fromMetadata) return fromMetadata;

  const inputRecord = parseTraceInputRecord(trace.input);
  if (!inputRecord) return "";

  return combinePromptParts(...readPromptPartsFromRecord(inputRecord));
};

export const combineThinkAndContent = (think: string, content: string): string => {
  const parts = [think.trim(), content.trim()].filter(Boolean);
  return parts.join("\n");
};

export const getTraceSessionId = (trace: TraceDomain): string =>
  trace.sessionId ??
  (readMetadataString(trace.metadata, "session_id") ||
    readMetadataString(trace.metadata, "session"));

/** Trace import names rows as `{sessionId}-turn-{turn}-{model}`. */
const parseTurnFromImportTraceName = (
  name: string | null | undefined,
): string => {
  if (!name) return "";
  const match = name.match(/-turn-([^-]+)-/);
  return match?.[1]?.trim() ?? "";
};

const parseModelFromImportTraceName = (
  name: string | null | undefined,
): string => {
  if (!name) return "";
  const match = name.match(/-turn-[^-]+-(.+)$/);
  return match?.[1]?.trim() ?? "";
};

export const getTraceTurn = (trace: TraceDomain): string =>
  readMetadataString(trace.metadata, "turn") ||
  parseTurnFromImportTraceName(trace.name);

export const getTraceModelRaw = (trace: TraceDomain): string =>
  readMetadataString(trace.metadata, "model") ||
  parseModelFromImportTraceName(trace.name);

export const getTraceModelGroup = (trace: TraceDomain): ModelGroupKey | null =>
  classifyTraceModel(getTraceModelRaw(trace));

export const getTraceAnswerFromMetadata = (trace: TraceDomain): string => {
  const think = readMetadataString(trace.metadata, "think");
  const content = readMetadataString(trace.metadata, "content");
  const combined = combineThinkAndContent(think, content);
  if (combined) return combined;

  const output = trace.output;
  if (typeof output === "string") return output;
  if (output && typeof output === "object" && !Array.isArray(output)) {
    const record = output as Record<string, unknown>;
    return combineThinkAndContent(
      typeof record.think === "string" ? record.think : "",
      typeof record.content === "string" ? record.content : "",
    );
  }
  return "";
};

export const getManualLabel2 = (metadata: unknown): string =>
  readMetadataString(metadata, "manual_label_2") ||
  readMetadataString(metadata, "manual_label2");

export const buildModelNotesFromMetadata = (metadata: unknown): string => {
  const badTags = readMetadataString(metadata, "manual_label");
  const goodTags = getManualLabel2(metadata);
  const badExplanation = readBadExplanationFromMetadata(metadata);
  const goodExplanation = readGoodExplanationFromMetadata(metadata);
  const parts: string[] = [];

  if (badTags.trim()) {
    parts.push(`bad_tags: ${badTags.trim()}`);
  }
  if (goodTags.trim()) {
    parts.push(`good_tags: ${goodTags.trim()}`);
  }
  if (badExplanation.trim()) {
    parts.push(`bad: ${badExplanation.trim()}`);
  }
  if (goodExplanation.trim()) {
    parts.push(`good: ${goodExplanation.trim()}`);
  }

  return parts.join("\n");
};

export const parseManualScore = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

export type GsbComparisonResult =
  | "tie"
  | "win"
  | "loss"
  | "win+"
  | "loss-"
  | "";

/** GSB from target manual_score minus benchmark manual_score. */
export const computeGsbFromManualScores = (
  targetScore: number | null,
  benchmarkScore: number | null,
): GsbComparisonResult => {
  if (targetScore === null || benchmarkScore === null) return "";
  const diff = Math.round(targetScore - benchmarkScore);

  if (diff === 0) return "tie";
  if (diff === 1 || diff === 2) return "win";
  if (diff === -1 || diff === -2) return "loss";
  if (diff === 3 || diff === 4) return "win+";
  if (diff === -3 || diff === -4) return "loss-";
  return "";
};

export const buildModelExportFields = (
  trace: TraceDomain,
  slot: "model1" | "model2",
): Record<string, string> => {
  const md = trace.metadata;

  return {
    [buildFixedModelExportFieldColumn(slot, "answer")]:
      getTraceAnswerFromMetadata(trace),
    [buildFixedModelExportFieldColumn(slot, "DCG_score")]:
      resolveClassifyDcgScoreForExport(md),
    [buildFixedModelExportFieldColumn(slot, "bad_tags")]: readMetadataString(
      md,
      "manual_label",
    ),
    [buildFixedModelExportFieldColumn(slot, "good_tags")]: getManualLabel2(md),
    [buildFixedModelExportFieldColumn(slot, "notes")]:
      buildModelNotesFromMetadata(md),
  };
};

export const buildExportRowFromTraces = ({
  targetTrace,
  benchmarkTrace,
  targetModel,
  benchmarkModel,
}: {
  targetTrace: TraceDomain;
  benchmarkTrace: TraceDomain | null;
  targetModel: ModelGroupKey;
  benchmarkModel: ModelGroupKey;
}): Record<string, string> => {
  const row: Record<string, string> = {
    session_id: getTraceSessionId(targetTrace),
    turn: getTraceTurn(targetTrace),
    prompt: getTracePromptForExport(targetTrace),
    primary_type: readMetadataString(targetTrace.metadata, "primary_type"),
    secondary_type: readMetadataString(targetTrace.metadata, "secondary_type"),
    task: readMetadataString(targetTrace.metadata, "task"),
    Capability: readMetadataString(targetTrace.metadata, "Capability"),
    level: readMetadataString(targetTrace.metadata, "level"),
  };

  Object.assign(row, buildModelExportFields(targetTrace, "model1"));

  if (benchmarkTrace) {
    Object.assign(row, buildModelExportFields(benchmarkTrace, "model2"));
  } else {
    for (const suffix of [
      "answer",
      "DCG_score",
      "bad_tags",
      "good_tags",
      "notes",
    ] as const) {
      row[buildFixedModelExportFieldColumn("model2", suffix)] = "";
    }
  }

  const targetScore = parseManualScore(
    row[buildFixedModelExportFieldColumn("model1", "DCG_score")] ?? "",
  );
  const benchmarkScore = benchmarkTrace
    ? parseManualScore(
        row[buildFixedModelExportFieldColumn("model2", "DCG_score")] ?? "",
      )
    : null;

  row[buildGsbColumn(targetModel, benchmarkModel)] = computeGsbFromManualScores(
    targetScore,
    benchmarkScore,
  );

  const targetNotes =
    row[buildFixedModelExportFieldColumn("model1", "notes")] ?? "";
  const benchmarkNotes = benchmarkTrace
    ? (row[buildFixedModelExportFieldColumn("model2", "notes")] ?? "")
    : "";
  row[buildGsbNoteColumn(targetModel, benchmarkModel)] = [targetNotes, benchmarkNotes]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n---\n");

  return row;
};

export const traceMatchesSessionTurnModel = (
  trace: TraceDomain,
  sessionId: string,
  turn: string,
  modelRaw: string,
): boolean => {
  if (getTraceSessionId(trace) !== sessionId) return false;
  if (getTraceTurn(trace) !== turn) return false;

  const traceModel = getTraceModelRaw(trace);
  if (
    normalizeModelForMatching(traceModel) ===
    normalizeModelForMatching(modelRaw)
  ) {
    return true;
  }

  const traceGroup = getTraceModelGroup(trace);
  const modelGroup = classifyTraceModel(modelRaw);
  return traceGroup !== null && modelGroup !== null && traceGroup === modelGroup;
};

export const findUniqueTraceBySessionTurnModel = ({
  traces,
  sessionId,
  turn,
  modelRaw,
}: {
  traces: TraceDomain[];
  sessionId: string;
  turn: string;
  modelRaw: string;
}): { trace: TraceDomain | null; error?: string } => {
  const matches = traces.filter((trace) =>
    traceMatchesSessionTurnModel(trace, sessionId, turn, modelRaw),
  );

  if (matches.length === 0) {
    return {
      trace: null,
      error: `No queue trace found for session=${sessionId}, turn=${turn}, model=${modelRaw}.`,
    };
  }

  if (matches.length > 1) {
    return {
      trace: null,
      error: `Multiple queue traces match session=${sessionId}, turn=${turn}, model=${modelRaw}.`,
    };
  }

  return { trace: matches[0] ?? null };
};

export const buildTracePatchFromUploadRow = (
  row: Record<string, string>,
): {
  metadataPatch: Record<string, string>;
  output: { think: string; content: string } | null;
} => {
  const sessionId =
    row.session_id?.trim() ?? row.session?.trim() ?? "";
  const manualLabel2 =
    row.manual_label_2?.trim() ?? row.manual_label2?.trim() ?? "";

  const metadataPatch: Record<string, string> = {
    session_id: sessionId,
    turn: row.turn?.trim() ?? "",
    model: row.model?.trim() ?? "",
    prompt1: row.prompt1?.trim() ?? "",
    prompt2: row.prompt2?.trim() ?? "",
    prompt3: row.prompt3?.trim() ?? "",
    GT: row.GT?.trim() ?? "",
    Rubric: row.Rubric?.trim() ?? "",
    think: row.think?.trim() ?? "",
    content: row.content?.trim() ?? "",
    manual_label: row.manual_label?.trim() ?? "",
    manual_label2: manualLabel2,
    manual_label_2: manualLabel2,
    manual_score: row.manual_score?.trim() ?? "",
    auto_label: row.auto_label?.trim() ?? "",
    auto_score: row.auto_score?.trim() ?? "",
  };

  const think = row.think?.trim() ?? "";
  const content = row.content?.trim() ?? "";
  const output =
    think || content ? { think, content } : null;

  return { metadataPatch, output };
};
