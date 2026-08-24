import type { TraceDomain } from "@langfuse/shared";
import { AnnotationQueueObjectType, AnnotationQueueStatus } from "@langfuse/shared";
import type { PrismaClient } from "@langfuse/shared/src/db";
import { getTracesByIds } from "@langfuse/shared/src/server";
import {
  getTraceModelRaw,
  getTraceSessionId,
  getTraceTurn,
} from "@/src/features/annotation-queues/lib/humanAnnotationColumns";
import { normalizeModelForMatching } from "@/src/features/annotation-queues/lib/modelNameNormalization";

export type TraceQueueMetadata = {
  sessionId: string;
  turn: string;
  model: string;
  traceId: string;
};

export class TraceQueueMetadataError extends Error {
  readonly missingFields: readonly string[];

  constructor(missingFields: readonly string[]) {
    super(`metadata 数据缺失：${missingFields.join("、")}`);
    this.name = "TraceQueueMetadataError";
    this.missingFields = missingFields;
  }
}

export const extractTraceQueueMetadata = (
  trace: TraceDomain,
): TraceQueueMetadata => {
  const sessionId = getTraceSessionId(trace).trim();
  const turn = getTraceTurn(trace).trim();
  const model = getTraceModelRaw(trace).trim();
  const traceId = trace.id.trim();

  const missingFields: string[] = [];
  if (!sessionId) missingFields.push("session_id");
  if (!turn) missingFields.push("turn");
  if (!model) missingFields.push("model");
  if (!traceId) missingFields.push("trace_id");

  if (missingFields.length > 0) {
    throw new TraceQueueMetadataError(missingFields);
  }

  return { sessionId, turn, model, traceId };
};

export const buildTraceQueueFingerprint = (
  metadata: TraceQueueMetadata,
): string =>
  [
    metadata.sessionId,
    metadata.turn,
    normalizeModelForMatching(metadata.model),
    metadata.traceId,
  ].join("|");

const pickKeeperQueueItem = <
  T extends { id: string; status: AnnotationQueueStatus; createdAt: Date },
>(
  items: T[],
): T => {
  const completed = items.filter(
    (item) => item.status === AnnotationQueueStatus.COMPLETED,
  );
  const pool = completed.length > 0 ? completed : items;
  return [...pool].sort(
    (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
  )[0]!;
};

export const pruneDuplicateQueueTraceItems = async ({
  prisma,
  projectId,
  queueId,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
}): Promise<number> => {
  const items = await prisma.annotationQueueItem.findMany({
    where: {
      projectId,
      queueId,
      objectType: AnnotationQueueObjectType.TRACE,
    },
    select: {
      id: true,
      objectId: true,
      status: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  if (items.length <= 1) return 0;

  const traces = await getTracesByIds(
    items.map((item) => item.objectId),
    projectId,
  );
  const traceById = new Map(traces.map((trace) => [trace.id, trace]));

  const byFingerprint = new Map<string, typeof items>();

  for (const item of items) {
    const trace = traceById.get(item.objectId);
    if (!trace) continue;

    let fingerprint: string;
    try {
      fingerprint = buildTraceQueueFingerprint(extractTraceQueueMetadata(trace));
    } catch {
      fingerprint = `object:${item.objectId}`;
    }

    const bucket = byFingerprint.get(fingerprint) ?? [];
    bucket.push(item);
    byFingerprint.set(fingerprint, bucket);
  }

  const itemIdsToDelete: string[] = [];
  for (const group of byFingerprint.values()) {
    if (group.length <= 1) continue;
    const keeper = pickKeeperQueueItem(group);
    for (const item of group) {
      if (item.id !== keeper.id) {
        itemIdsToDelete.push(item.id);
      }
    }
  }

  if (itemIdsToDelete.length === 0) return 0;

  await prisma.annotationQueueItem.deleteMany({
    where: {
      projectId,
      id: { in: itemIdsToDelete },
    },
  });

  return itemIdsToDelete.length;
};

export const filterTraceIdsForQueueAssignment = async ({
  prisma,
  projectId,
  queueId,
  traceIds,
  onMetadataError = "throw",
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  traceIds: string[];
  onMetadataError?: "throw" | "skip";
}): Promise<{
  objectIdsToAdd: string[];
  skippedCount: number;
  metadataSkippedCount: number;
}> => {
  const uniqueIncomingTraceIds = [...new Set(traceIds.map((id) => id.trim()))].filter(
    Boolean,
  );

  if (uniqueIncomingTraceIds.length === 0) {
    return { objectIdsToAdd: [], skippedCount: 0, metadataSkippedCount: 0 };
  }

  const incomingTraces = await getTracesByIds(uniqueIncomingTraceIds, projectId);
  const incomingTraceById = new Map(
    incomingTraces.map((trace) => [trace.id, trace]),
  );

  const incomingFingerprints = new Map<string, string>();
  let metadataSkippedCount = 0;

  for (const traceId of uniqueIncomingTraceIds) {
    const trace = incomingTraceById.get(traceId);
    if (!trace) {
      if (onMetadataError === "throw") {
        throw new TraceQueueMetadataError(["trace_id"]);
      }
      metadataSkippedCount += 1;
      continue;
    }

    try {
      const metadata = extractTraceQueueMetadata(trace);
      incomingFingerprints.set(traceId, buildTraceQueueFingerprint(metadata));
    } catch (error) {
      if (onMetadataError === "throw") {
        throw error;
      }
      metadataSkippedCount += 1;
    }
  }

  const existingItems = await prisma.annotationQueueItem.findMany({
    where: {
      projectId,
      queueId,
      objectType: AnnotationQueueObjectType.TRACE,
    },
    select: { objectId: true },
  });

  const existingTraceIds = existingItems.map((item) => item.objectId);
  const existingTraces =
    existingTraceIds.length > 0
      ? await getTracesByIds(existingTraceIds, projectId)
      : [];

  const existingFingerprintSet = new Set<string>();
  for (const trace of existingTraces) {
    try {
      existingFingerprintSet.add(
        buildTraceQueueFingerprint(extractTraceQueueMetadata(trace)),
      );
    } catch {
      // Legacy rows without complete metadata are ignored for fingerprint matching.
    }
  }

  const objectIdsToAdd: string[] = [];
  let skippedCount = 0;

  for (const traceId of uniqueIncomingTraceIds) {
    const fingerprint = incomingFingerprints.get(traceId);
    if (!fingerprint) continue;

    if (existingFingerprintSet.has(fingerprint)) {
      skippedCount += 1;
      continue;
    }

    objectIdsToAdd.push(traceId);
    existingFingerprintSet.add(fingerprint);
  }

  return { objectIdsToAdd, skippedCount, metadataSkippedCount };
};
