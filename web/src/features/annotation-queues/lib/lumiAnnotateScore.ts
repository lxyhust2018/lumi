import {
  ScoreDataTypeEnum,
  ScoreSourceEnum,
  type ScoreDomain,
} from "@langfuse/shared";
import {
  buildClassifyNotesFromExplanations,
  computeClassifyDcgScoreFromLabels,
  formatClassifyDcgScore,
  serializeTagGroups,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";

export const LUMI_ANNOTATE_SCORE_NAME = "lumi_annotate";

/** Placeholder for TEXT score rows; payload lives in metadata. */
export const LUMI_ANNOTATE_STRING_VALUE = "lumi_annotate";

export const LumiAnnotateMetadataKeys = {
  benchmarkModel: "benchmark_model",
  sessionId: "session_id",
  turn: "turn",
  prompt: "prompt",
  primaryType: "primary_type",
  secondaryType: "secondary_type",
  task: "task",
  capability: "Capability",
  level: "level",
  targetModel: "target_model",
  model1Answer: "model1_answer",
  model1DcgScore: "model1_DCG_score",
  model1BadTags: "model1_bad_tags",
  model1GoodTags: "model1_good_tags",
  model1Notes: "model1_notes",
  model2Answer: "model2_answer",
  model2DcgScore: "model2_DCG_score",
  model2BadTags: "model2_bad_tags",
  model2GoodTags: "model2_good_tags",
  model2Notes: "model2_notes",
  gsb: "model1_vs_model2_GSB",
  gsbNote: "model1_vs_model2_GSB_note",
} as const;

export const isLumiAnnotateScore = (score: ScoreDomain): boolean =>
  score.name === LUMI_ANNOTATE_SCORE_NAME &&
  score.source === ScoreSourceEnum.ANNOTATION &&
  score.dataType === ScoreDataTypeEnum.TEXT;

export const metadataRecordToStringMap = (
  metadata: ScoreDomain["metadata"] | undefined,
): Record<string, string> => {
  if (!metadata || typeof metadata !== "object") return {};
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => [
      key,
      typeof value === "string"
        ? value
        : value === null || value === undefined
          ? ""
          : JSON.stringify(value),
    ]),
  );
};

export const buildModel1MetadataPatch = ({
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
}: {
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
}): Record<string, string> => {
  const dcgScore = computeClassifyDcgScoreFromLabels({
    badTagGroups,
    goodTagGroups,
    badExplanationGroups,
    goodExplanationGroups,
  });

  return {
    [LumiAnnotateMetadataKeys.model1BadTags]: serializeTagGroups(badTagGroups),
    [LumiAnnotateMetadataKeys.model1GoodTags]: serializeTagGroups(goodTagGroups),
    [LumiAnnotateMetadataKeys.model1Notes]: buildClassifyNotesFromExplanations({
      badExplanationGroups,
      goodExplanationGroups,
    }),
    [LumiAnnotateMetadataKeys.model1DcgScore]: formatClassifyDcgScore(dcgScore),
  };
};

export const mergeScoreMetadata = (
  existing: ScoreDomain["metadata"] | undefined,
  patch: Record<string, string>,
): Record<string, string> => ({
  ...metadataRecordToStringMap(existing),
  ...patch,
});
