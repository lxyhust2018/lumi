import {
  ScoreDataTypeEnum,
  ScoreSourceEnum,
} from "@langfuse/shared";
import {
  convertDateToClickhouseDateTime,
  convertTraceDomainToClickhouse,
  getScoresForTraces,
  getTraceById,
  logger,
  upsertScore,
  upsertTrace,
} from "@langfuse/shared/src/server";
import {
  buildClassifyMetadataPatch,
  filterValidClassifyGroupsFromLabels,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";
import type { ClassifyLabelStorage } from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";
import {
  buildModel1MetadataPatch,
  isLumiAnnotateScore,
  LUMI_ANNOTATE_SCORE_NAME,
  LUMI_ANNOTATE_STRING_VALUE,
  mergeScoreMetadata,
} from "@/src/features/annotation-queues/lib/lumiAnnotateScore";

type SaveClassifyLabelsParams = {
  projectId: string;
  traceId: string;
  observationId?: string;
  queueId?: string;
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  storage: ClassifyLabelStorage;
  authorUserId: string;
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

const syncExistingLumiAnnotateScores = async ({
  projectId,
  traceId,
  queueId,
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
  authorUserId,
}: {
  projectId: string;
  traceId: string;
  queueId?: string;
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  authorUserId: string;
}) => {
  const scores = await getScoresForTraces({
    projectId,
    traceIds: [traceId],
    excludeMetadata: false,
  });

  const lumiScores = scores.filter(isLumiAnnotateScore);
  if (lumiScores.length === 0) return;

  const model1Patch = buildModel1MetadataPatch({
    badTagGroups,
    goodTagGroups,
    badExplanationGroups,
    goodExplanationGroups,
  });
  const timestamp = new Date();

  for (const existing of lumiScores) {
    try {
      await upsertScore({
        id: existing.id,
        project_id: projectId,
        timestamp: convertDateToClickhouseDateTime(existing.timestamp),
        trace_id: traceId,
        observation_id: existing.observationId,
        session_id: existing.sessionId,
        name: LUMI_ANNOTATE_SCORE_NAME,
        value: 0,
        string_value: existing.stringValue ?? LUMI_ANNOTATE_STRING_VALUE,
        source: ScoreSourceEnum.ANNOTATION,
        comment: existing.comment,
        author_user_id: authorUserId,
        config_id: existing.configId,
        data_type: ScoreDataTypeEnum.TEXT,
        queue_id: queueId ?? existing.queueId,
        environment: existing.environment,
        created_at: convertDateToClickhouseDateTime(existing.createdAt),
        updated_at: convertDateToClickhouseDateTime(timestamp),
        metadata: mergeScoreMetadata(existing.metadata, model1Patch),
      });
    } catch (error) {
      logger.error("Failed to sync model1 fields on lumi_annotate score", {
        scoreId: existing.id,
        traceId,
        error,
      });
    }
  }
};

export const saveClassifyLabels = async ({
  projectId,
  traceId,
  observationId,
  queueId,
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
  storage,
  authorUserId,
}: SaveClassifyLabelsParams) => {
  const clickhouseTrace = await getTraceById({
    traceId,
    projectId,
    clickhouseFeatureTag: "classify-annotation",
  });

  if (!clickhouseTrace) {
    throw new Error(`Trace not found: ${traceId}`);
  }

  const {
    badTagGroups: validBadTagGroups,
    goodTagGroups: validGoodTagGroups,
    badExplanationGroups: validBadExplanationGroups,
    goodExplanationGroups: validGoodExplanationGroups,
  } = filterValidClassifyGroupsFromLabels({
    badTagGroups,
    goodTagGroups,
    badExplanationGroups,
    goodExplanationGroups,
  });

  const metadataPatch = buildClassifyMetadataPatch({
    badTagGroups: validBadTagGroups,
    goodTagGroups: validGoodTagGroups,
    badExplanationGroups: validBadExplanationGroups,
    goodExplanationGroups: validGoodExplanationGroups,
    storage,
  });

  clickhouseTrace.metadata = mergeTraceMetadata(
    clickhouseTrace.metadata,
    metadataPatch,
  );

  await upsertTrace(convertTraceDomainToClickhouse(clickhouseTrace));

  await syncExistingLumiAnnotateScores({
    projectId,
    traceId,
    queueId,
    badTagGroups: validBadTagGroups,
    goodTagGroups: validGoodTagGroups,
    badExplanationGroups: validBadExplanationGroups,
    goodExplanationGroups: validGoodExplanationGroups,
    authorUserId,
  });

  return {
    badTagGroups: validBadTagGroups,
    goodTagGroups: validGoodTagGroups,
    badExplanationGroups: validBadExplanationGroups,
    goodExplanationGroups: validGoodExplanationGroups,
    metadata: clickhouseTrace.metadata,
  };
};
