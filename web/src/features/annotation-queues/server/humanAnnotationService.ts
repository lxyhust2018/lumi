import type { PrismaClient } from "@langfuse/shared/src/db";
import {
  AnnotationQueueObjectType,
  type TraceDomain,
} from "@langfuse/shared";
import {
  convertTraceDomainToClickhouse,
  getObservationsById,
  getTracesByIds,
  upsertTrace,
} from "@langfuse/shared/src/server";
import {
  classifyTraceModel,
  MODEL_GROUPS,
  type ModelGroupKey,
} from "@/src/features/annotation-queues/lib/modelGroups";
import {
  buildClassifyQuestionKey,
  compareClassifyTurn,
} from "@/src/features/annotation-queues/lib/classifyNavigation";
import {
  buildExportHeaders,
  buildExportRowFromTraces,
  buildTracePatchFromUploadRow,
  findUniqueTraceBySessionTurnModel,
  getTraceModelRaw,
  getTraceSessionId,
  getTraceTurn,
} from "@/src/features/annotation-queues/lib/humanAnnotationColumns";
import {
  buildHumanAnnotationExportXlsx,
  formatHumanAnnotationExportFileName,
  parseHumanAnnotationUploadXlsx,
} from "@/src/features/annotation-queues/lib/parseHumanAnnotationFile";
import { importTracesFromFileService } from "@/src/features/traces-import/server/importTracesFromFileService";
import {
  filterTraceIdsForQueueAssignment,
  pruneDuplicateQueueTraceItems,
} from "@/src/features/annotation-queues/lib/annotationQueueTraceDedup";

const MAX_IMPORT_ROWS = 5000;

type SkippedRow = {
  rowIndex: number;
  message: string;
};

const mergeTraceMetadata = (
  existing: unknown,
  patch: Record<string, string>,
): Record<string, string> => {
  const base =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? Object.fromEntries(
          Object.entries(existing as Record<string, unknown>).map(
            ([key, value]) => [
              key,
              typeof value === "string" ? value : JSON.stringify(value),
            ],
          ),
        )
      : {};
  return { ...base, ...patch };
};

const buildQueueTraceIndex = (
  traces: TraceDomain[],
): Map<string, TraceDomain> => {
  const index = new Map<string, TraceDomain>();

  for (const trace of traces) {
    const sessionId = getTraceSessionId(trace);
    const turn = getTraceTurn(trace);
    const modelKey = classifyTraceModel(getTraceModelRaw(trace));
    if (!sessionId || !turn || !modelKey) continue;
    index.set(`${sessionId}|${turn}|${modelKey}`, trace);
  }

  return index;
};

const getQuestionKeyFromTrace = (trace: TraceDomain): string =>
  buildClassifyQuestionKey(getTraceSessionId(trace), getTraceTurn(trace));

const filterTracesByQuestionKeys = (
  traces: TraceDomain[],
  questionKeys?: string[],
): TraceDomain[] => {
  if (!questionKeys || questionKeys.length === 0) return traces;

  const keySet = new Set(questionKeys.map((questionKey) => questionKey.trim()));
  return traces.filter((trace) => keySet.has(getQuestionKeyFromTrace(trace)));
};

/** Benchmark models that co-exist with the target on at least one session+turn question. */
const collectBenchmarkModelsForExport = (
  traces: TraceDomain[],
  activeModel: ModelGroupKey,
): ModelGroupKey[] => {
  const modelsByQuestion = new Map<string, Set<ModelGroupKey>>();

  for (const trace of traces) {
    const modelKey = classifyTraceModel(getTraceModelRaw(trace));
    if (!modelKey) continue;

    const questionKey = getQuestionKeyFromTrace(trace);
    const models =
      modelsByQuestion.get(questionKey) ?? new Set<ModelGroupKey>();
    models.add(modelKey);
    modelsByQuestion.set(questionKey, models);
  }

  const benchmarkModels = new Set<ModelGroupKey>();
  for (const models of modelsByQuestion.values()) {
    if (!models.has(activeModel)) continue;
    for (const modelKey of models) {
      if (modelKey !== activeModel) {
        benchmarkModels.add(modelKey);
      }
    }
  }

  return MODEL_GROUPS.map((group) => group.key).filter((key) =>
    benchmarkModels.has(key),
  );
};

export const getQueueTraces = async ({
  prisma,
  projectId,
  queueId,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
}): Promise<TraceDomain[]> => {
  const items = await prisma.annotationQueueItem.findMany({
    where: {
      projectId,
      queueId,
    },
    select: {
      objectId: true,
      objectType: true,
    },
  });

  if (items.length === 0) return [];

  const observationItems = items.filter(
    (item) => item.objectType === AnnotationQueueObjectType.OBSERVATION,
  );
  const observationIdToTraceId = new Map<string, string>();
  if (observationItems.length > 0) {
    const observations = await getObservationsById(
      observationItems.map((item) => item.objectId),
      projectId,
    );
    for (const observation of observations) {
      if (observation.traceId) {
        observationIdToTraceId.set(observation.id, observation.traceId);
      }
    }
  }

  const traceIds = Array.from(
    new Set(
      items
        .map((item) =>
          item.objectType === AnnotationQueueObjectType.TRACE
            ? item.objectId
            : observationIdToTraceId.get(item.objectId),
        )
        .filter((traceId): traceId is string => Boolean(traceId)),
    ),
  );

  if (traceIds.length === 0) return [];

  return getTracesByIds(traceIds, projectId);
};

export const getQueueTargetTraces = async ({
  prisma,
  projectId,
  queueId,
  activeModel,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  activeModel: ModelGroupKey;
}): Promise<TraceDomain[]> => {
  const traces = await getQueueTraces({ prisma, projectId, queueId });
  return traces.filter(
    (trace) => classifyTraceModel(getTraceModelRaw(trace)) === activeModel,
  );
};

export const exportHumanAnnotationComparison = async ({
  prisma,
  projectId,
  queueId,
  activeModel,
  questionKeys: filterQuestionKeys,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  activeModel: ModelGroupKey;
  questionKeys?: string[];
}) => {
  const queueTraces = await getQueueTraces({ prisma, projectId, queueId });
  const scopedQueueTraces = filterTracesByQuestionKeys(
    queueTraces,
    filterQuestionKeys,
  );
  const queueIndex = buildQueueTraceIndex(scopedQueueTraces);

  let targetTraces = scopedQueueTraces.filter(
    (trace) => classifyTraceModel(getTraceModelRaw(trace)) === activeModel,
  );

  targetTraces = [...targetTraces].sort((left, right) => {
    const sessionDiff = getTraceSessionId(left).localeCompare(
      getTraceSessionId(right),
    );
    if (sessionDiff !== 0) return sessionDiff;
    return compareClassifyTurn(getTraceTurn(left), getTraceTurn(right));
  });

  const benchmarkModels = collectBenchmarkModelsForExport(
    scopedQueueTraces,
    activeModel,
  );

  const files = (
    await Promise.all(
      benchmarkModels.map(async (benchmarkModel) => {
        const rows = targetTraces.flatMap((targetTrace) => {
          const sessionId = getTraceSessionId(targetTrace);
          const turn = getTraceTurn(targetTrace);
          const benchmarkTrace =
            sessionId && turn
              ? (queueIndex.get(`${sessionId}|${turn}|${benchmarkModel}`) ??
                null)
              : null;

          if (!benchmarkTrace) return [];

          return [
            buildExportRowFromTraces({
              targetTrace,
              benchmarkTrace,
              targetModel: activeModel,
              benchmarkModel,
            }),
          ];
        });

        if (rows.length === 0) return null;

        const headers = buildExportHeaders(activeModel, benchmarkModel);
        const buffer = await buildHumanAnnotationExportXlsx({ headers, rows });
        return {
          fileName: formatHumanAnnotationExportFileName({
            targetModel: activeModel,
            benchmarkModel,
          }),
          mimeType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          base64: Buffer.from(buffer).toString("base64"),
          rowCount: rows.length,
          benchmarkModel,
        };
      }),
    )
  ).filter((file): file is NonNullable<typeof file> => file !== null);

  return { files };
};

export const importHumanAnnotationComparison = async ({
  prisma,
  projectId,
  queueId,
  fileBase64,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  fileBase64: string;
}) => {
  const parsed = await parseHumanAnnotationUploadXlsx({ fileBase64 });
  if (parsed.totalRows > MAX_IMPORT_ROWS) {
    throw new Error(
      `Human annotation import supports at most ${MAX_IMPORT_ROWS} rows per file.`,
    );
  }

  const queueTraces = await getQueueTraces({
    prisma,
    projectId,
    queueId,
  });

  const accepted: number[] = [];
  const skipped: SkippedRow[] = [];

  for (const row of parsed.rows) {
    const sessionId =
      row.values.session_id?.trim() ?? row.values.session?.trim() ?? "";
    const turn = row.values.turn?.trim() ?? "";
    const modelRaw = row.values.model?.trim() ?? "";

    if (!sessionId || !turn || !modelRaw) {
      skipped.push({
        rowIndex: row.rowIndex,
        message: "session_id, turn, and model are required.",
      });
      continue;
    }

    const { trace, error } = findUniqueTraceBySessionTurnModel({
      traces: queueTraces,
      sessionId,
      turn,
      modelRaw,
    });

    if (!trace) {
      skipped.push({
        rowIndex: row.rowIndex,
        message: error ?? "No matching queue trace found.",
      });
      continue;
    }

    const { metadataPatch, output } = buildTracePatchFromUploadRow(row.values);
    trace.metadata = mergeTraceMetadata(trace.metadata, metadataPatch);
    if (output) {
      trace.output = output;
    }
    if (sessionId) {
      trace.sessionId = sessionId;
    }

    await upsertTrace(convertTraceDomainToClickhouse(trace));
    accepted.push(row.rowIndex);
  }

  return {
    totalRows: parsed.totalRows,
    acceptedCount: accepted.length,
    skippedCount: skipped.length,
    skipped,
  };
};

const getTraceImportFormat = (fileName: string): "csv" | "xlsx" =>
  fileName.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv";

export const importTracesToAnnotationQueue = async ({
  prisma,
  projectId,
  queueId,
  fileBase64,
  fileName,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  fileBase64: string;
  fileName: string;
}) => {
  const queue = await prisma.annotationQueue.findFirst({
    where: { id: queueId, projectId },
    select: { id: true },
  });
  if (!queue) {
    throw new Error("Annotation queue not found.");
  }

  const importResult = await importTracesFromFileService({
    projectId,
    fileName,
    fileBase64,
    format: getTraceImportFormat(fileName),
    idStrategy: "deterministic",
    createGeneration: true,
  });

  let queueAssignedCount = 0;
  let queueSkippedCount = 0;
  let queueMetadataSkippedCount = 0;
  if (importResult.importedTraceIds.length > 0) {
    await pruneDuplicateQueueTraceItems({
      prisma,
      projectId,
      queueId,
    });

    const filtered = await filterTraceIdsForQueueAssignment({
      prisma,
      projectId,
      queueId,
      traceIds: importResult.importedTraceIds,
      onMetadataError: "skip",
    });

    queueSkippedCount = filtered.skippedCount;
    queueMetadataSkippedCount = filtered.metadataSkippedCount;

    if (filtered.objectIdsToAdd.length > 0) {
      const { count } = await prisma.annotationQueueItem.createMany({
        data: filtered.objectIdsToAdd.map((traceId) => ({
          projectId,
          queueId,
          objectId: traceId,
          objectType: AnnotationQueueObjectType.TRACE,
        })),
      });
      queueAssignedCount = count;
    }
  }

  const { importedTraceIds: _importedTraceIds, ...importSummary } = importResult;

  return {
    ...importSummary,
    queueAssignedCount,
    queueSkippedCount,
    queueMetadataSkippedCount,
  };
};
