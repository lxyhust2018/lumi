import type { api } from "@/src/utils/api";
import type { MetadataDomainClient } from "@/src/utils/clientSideDomainTypes";

type TrpcUtils = ReturnType<typeof api.useUtils>;

const parseMetadataRecord = (
  metadata: unknown,
): Record<string, unknown> | null => {
  if (!metadata) return null;
  if (typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata as Record<string, unknown>;
  }
  if (typeof metadata === "string") {
    const trimmed = metadata.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
};

/** Trace metadata in the client cache is always a JSON string. */
export const mergeClassifyMetadataForClient = (
  existing: MetadataDomainClient,
  patch: Record<string, string>,
): MetadataDomainClient => {
  const base = parseMetadataRecord(existing) ?? {};
  return JSON.stringify({ ...base, ...patch });
};

/** Observation / batchIO metadata may be string or object — preserve the shape. */
export const mergeClassifyMetadataPreservingFormat = <T>(
  existing: T,
  patch: Record<string, string>,
): T => {
  const base = parseMetadataRecord(existing) ?? {};
  const next = { ...base, ...patch };
  if (typeof existing === "string") {
    return JSON.stringify(next) as T;
  }
  return next as T;
};

type PatchClassifyMetadataCacheParams = {
  utils: TrpcUtils;
  projectId: string;
  traceId: string;
  metadataPatch: Record<string, string>;
  isBetaEnabled: boolean;
};

export const patchClassifyMetadataInClientCache = ({
  utils,
  projectId,
  traceId,
  metadataPatch,
  isBetaEnabled,
}: PatchClassifyMetadataCacheParams) => {
  if (!isBetaEnabled) {
    utils.traces.byIdWithObservationsAndScores.setData(
      { projectId, traceId },
      (old) =>
        old
          ? {
              ...old,
              metadata: mergeClassifyMetadataForClient(
                old.metadata,
                metadataPatch,
              ),
            }
          : old,
    );
    return;
  }

  const eventsInput = { projectId, traceId };
  const eventsData = utils.events.byTraceId.getData(eventsInput);
  if (!eventsData?.observations?.length) return;

  const root = eventsData.observations.find(
    (observation) => !observation.parentObservationId,
  );
  if (!root) return;

  const mergedMetadata = mergeClassifyMetadataPreservingFormat(
    root.metadata,
    metadataPatch,
  );

  utils.events.byTraceId.setData(eventsInput, (old) => {
    if (!old) return old;
    return {
      ...old,
      observations: old.observations.map((observation) =>
        !observation.parentObservationId
          ? { ...observation, metadata: mergedMetadata }
          : observation,
      ),
    };
  });

  const startTimes = eventsData.observations.map((observation) =>
    observation.startTime.getTime(),
  );
  const batchIOInput = {
    projectId,
    observations: [{ id: root.id, traceId }],
    minStartTime: new Date(Math.min(...startTimes)),
    maxStartTime: new Date(Math.max(...startTimes)),
    truncated: false,
  };

  utils.events.batchIO.setData(batchIOInput, (old) => {
    if (!old?.length) return old;
    return old.map((row, index) =>
      index === 0
        ? {
            ...row,
            metadata: mergeClassifyMetadataPreservingFormat(
              row.metadata,
              metadataPatch,
            ),
          }
        : row,
    );
  });
};
