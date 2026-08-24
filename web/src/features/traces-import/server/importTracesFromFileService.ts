import { createHash, randomUUID } from "crypto";

import { eventTypes, processEventBatch } from "@langfuse/shared/src/server";

import type {
  ImportTracesFromFileInput,
  TraceImportError,
  TraceImportResult,
  TraceImportWarning,
} from "../schema";
import { parseTraceImportCsv } from "./parseTraceImportFile";

const INGESTION_CHUNK_SIZE = 500;
export const MAX_TRACE_IMPORT_ROWS = 5000;

const chunkArray = <T,>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const buildGenerationId = (traceId: string) =>
  `generation-import-${createHash("sha256").update(traceId).digest("hex").slice(0, 32)}`;

export type ImportTracesFromFileServiceResult = TraceImportResult & {
  importedTraceIds: string[];
};

export const importTracesFromFileService = async (
  input: ImportTracesFromFileInput,
): Promise<ImportTracesFromFileServiceResult> => {
  const parsed = await parseTraceImportCsv({
    fileBase64: input.fileBase64,
    fileName: input.fileName,
    idStrategy: input.idStrategy,
    format: input.format,
  });

  if (parsed.totalRows > MAX_TRACE_IMPORT_ROWS) {
    throw new Error(
      `Trace import supports at most ${MAX_TRACE_IMPORT_ROWS} rows per file. The uploaded file contains ${parsed.totalRows} rows.`,
    );
  }

  const rowIndexToTraceId = new Map(
    parsed.rows.map((row) => [row.rowIndex, row.traceId] as const),
  );
  const eventIdToRowIndex = new Map<string, number>();
  const traceEventIds = new Set<string>();

  const events = parsed.rows.flatMap((row) => {
    const traceEventId = randomUUID();
    eventIdToRowIndex.set(traceEventId, row.rowIndex);
    traceEventIds.add(traceEventId);

    const traceEvent = {
      id: traceEventId,
      type: eventTypes.TRACE_CREATE,
      timestamp: new Date().toISOString(),
      body: {
        id: row.traceId,
        timestamp: row.timestamp,
        name: row.name,
        userId: row.userId,
        sessionId: row.sessionId,
        input: row.input,
        output: row.output,
        metadata: row.metadata,
        tags: row.tags,
      },
    };

    if (!input.createGeneration) return [traceEvent];

    const generationEventId = randomUUID();
    eventIdToRowIndex.set(generationEventId, row.rowIndex);
    const generationEvent = {
      id: generationEventId,
      type: eventTypes.GENERATION_CREATE,
      timestamp: new Date().toISOString(),
      body: {
        id: buildGenerationId(row.traceId),
        traceId: row.traceId,
        name: `${row.model} generation`,
        startTime: row.timestamp,
        endTime: row.timestamp,
        completionStartTime: row.timestamp,
        model: row.model,
        input: row.input,
        output: row.output,
        metadata: row.metadata,
      },
    };

    return [traceEvent, generationEvent];
  });

  const auth = {
    validKey: true as const,
    scope: {
      projectId: input.projectId,
      accessLevel: "project" as const,
    },
  };

  const ingestionErrors: TraceImportError[] = [];
  const importedTraceIds = new Set<string>();
  let acceptedTraceCount = 0;

  for (const chunk of chunkArray(events, INGESTION_CHUNK_SIZE)) {
    const result = await processEventBatch(chunk, auth, {
      source: "api",
    });

    for (const success of result.successes) {
      if (!traceEventIds.has(success.id)) continue;
      acceptedTraceCount += 1;
      const rowIndex = eventIdToRowIndex.get(success.id);
      if (rowIndex === undefined) continue;
      const traceId = rowIndexToTraceId.get(rowIndex);
      if (traceId) importedTraceIds.add(traceId);
    }

    ingestionErrors.push(
      ...result.errors.map((error) => ({
        rowIndex: eventIdToRowIndex.get(error.id) ?? -1,
        message: error.error ?? error.message ?? "Unknown ingestion error",
      })),
    );
  }

  const warnings: TraceImportWarning[] = parsed.warnings;

  return {
    totalRows: parsed.totalRows,
    acceptedCount: acceptedTraceCount,
    failedCount: parsed.errors.length + ingestionErrors.length,
    errors: [...parsed.errors, ...ingestionErrors],
    warnings,
    importedTraceIds: Array.from(importedTraceIds),
  };
};
