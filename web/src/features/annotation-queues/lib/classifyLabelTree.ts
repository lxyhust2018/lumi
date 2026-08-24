import classifyLabelTreeJson from "@/src/features/annotation-queues/config/classify-label-tree.json";
import {
  ClassifyLabelTreeConfigSchema,
  type ClassifyLabelStorage,
  type ClassifyLabelTreeConfig,
  type ClassifyTag,
  type ClassifyTagGroup,
} from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";

let cachedConfig: ClassifyLabelTreeConfig | null = null;

export const getClassifyLabelTreeConfig = (): ClassifyLabelTreeConfig => {
  if (!cachedConfig) {
    cachedConfig = ClassifyLabelTreeConfigSchema.parse(classifyLabelTreeJson);
  }
  return cachedConfig;
};

export const getClassifyLabelStorage = (): ClassifyLabelStorage =>
  getClassifyLabelTreeConfig().storage;

export const getClassifyTagGroups = (
  config: ClassifyLabelTreeConfig = getClassifyLabelTreeConfig(),
): ClassifyTagGroup[] => config.groups;

export const getBadTagGroup = (
  config: ClassifyLabelTreeConfig = getClassifyLabelTreeConfig(),
): ClassifyTagGroup | undefined =>
  config.groups.find(
    (group) => group.metadataField === config.storage.badLabelField,
  );

export const getGoodTagGroup = (
  config: ClassifyLabelTreeConfig = getClassifyLabelTreeConfig(),
): ClassifyTagGroup | undefined =>
  config.groups.find(
    (group) => group.metadataField === config.storage.goodLabelField,
  );

export const getAllTagsInGroup = (group: ClassifyTagGroup): ClassifyTag[] =>
  group.categories.flatMap((category) => category.tags);

export const findTagInGroup = (
  group: ClassifyTagGroup,
  tagId: string,
): ClassifyTag | null =>
  getAllTagsInGroup(group).find((tag) => tag.id === tagId) ?? null;

export const tagLabelsFromIds = (
  group: ClassifyTagGroup,
  tagIds: string[],
): string[] =>
  tagIds
    .map((tagId) => findTagInGroup(group, tagId)?.label)
    .filter((label): label is string => Boolean(label));

export const tagIdsFromLabels = (
  group: ClassifyTagGroup,
  labels: string[],
): string[] => {
  const tags = getAllTagsInGroup(group);
  const labelSet = new Set(labels.map((label) => label.trim()).filter(Boolean));
  return tags
    .filter((tag) => labelSet.has(tag.label))
    .map((tag) => tag.id);
};

const parseStringArrayField = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      return trimmed
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }
  return [];
};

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

export const readTagCombinationFromMetadata = (
  metadata: unknown,
  field: string,
): string[] => {
  const record = parseMetadataRecord(metadata);
  if (!record) return [];
  return parseStringArrayField(record[field]);
};

export const readBadTagsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string[] => readBadTagGroupsFromMetadata(metadata, storage).flat();

export const readGoodTagsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string[] => readGoodTagGroupsFromMetadata(metadata, storage).flat();

export const parseExplanationGroupsField = (value: unknown): string[] => {
  if (value === undefined || value === null) return [""];

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [""];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (
        Array.isArray(parsed) &&
        parsed.every((item) => typeof item === "string")
      ) {
        return parsed.length > 0 ? parsed : [""];
      }
    } catch {
      return [trimmed];
    }
    return [trimmed];
  }

  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value.length > 0 ? value : [""];
  }

  return [""];
};

export const alignExplanationGroups = (
  explanations: string[],
  groupCount: number,
): string[] => {
  const targetCount = Math.max(groupCount, 1);
  const aligned = [...explanations];
  while (aligned.length < targetCount) {
    aligned.push("");
  }
  return aligned.slice(0, targetCount);
};

export const readExplanationGroupsFromMetadata = (
  metadata: unknown,
  field: string,
  tagGroupCount = 1,
): string[] => {
  const record = parseMetadataRecord(metadata);
  if (!record) return alignExplanationGroups([], tagGroupCount);
  return alignExplanationGroups(
    parseExplanationGroupsField(record[field]),
    tagGroupCount,
  );
};

export const readBadExplanationGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  tagGroupCount = 1,
): string[] =>
  readExplanationGroupsFromMetadata(
    metadata,
    storage.badExplanationField,
    tagGroupCount,
  );

export const readGoodExplanationGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  tagGroupCount = 1,
): string[] =>
  readExplanationGroupsFromMetadata(
    metadata,
    storage.goodExplanationField,
    tagGroupCount,
  );

export const readBadExplanationFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string => {
  const groups = readBadExplanationGroupsFromMetadata(metadata, storage);
  return groups.map((item) => item.trim()).filter(Boolean).join("\n\n");
};

export const readGoodExplanationFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string => {
  const groups = readGoodExplanationGroupsFromMetadata(metadata, storage);
  return groups.map((item) => item.trim()).filter(Boolean).join("\n\n");
};

/** @deprecated Use readBadExplanationFromMetadata */
export const readClassifyExplanationFromMetadata = readBadExplanationFromMetadata;

export const serializeExplanationGroups = (groups: string[]): string => {
  const normalized = groups.map((group) => group.trim());
  if (normalized.every((group) => !group)) return "";
  if (normalized.length === 1) return normalized[0] ?? "";
  return JSON.stringify(normalized);
};

const formatExplanationGroupsForNotes = (groups: string[]): string => {
  const normalized = groups.map((group) => group.trim()).filter(Boolean);
  if (normalized.length === 0) return "";
  if (normalized.length === 1) return normalized[0]!;
  return normalized
    .map((group, index) => `[${index + 1}] ${group}`)
    .join(" | ");
};

export const buildClassifyNotesFromExplanations = ({
  badExplanationGroups,
  goodExplanationGroups,
  badExplanation,
  goodExplanation,
}: {
  badExplanationGroups?: string[] | null;
  goodExplanationGroups?: string[] | null;
  badExplanation?: string | null;
  goodExplanation?: string | null;
}): string => {
  const parts: string[] = [];
  const bad = badExplanationGroups
    ? formatExplanationGroupsForNotes(badExplanationGroups)
    : (badExplanation?.trim() ?? "");
  const good = goodExplanationGroups
    ? formatExplanationGroupsForNotes(goodExplanationGroups)
    : (goodExplanation?.trim() ?? "");
  if (bad) parts.push(`bad: ${bad}`);
  if (good) parts.push(`good: ${good}`);
  return parts.join("\n");
};

export const serializeTagCombination = (tags: string[]): string =>
  JSON.stringify(tags);

export const serializeTagGroups = (groups: string[][]): string => {
  const normalized = groups
    .map((group) => group.map((tag) => tag.trim()).filter(Boolean))
    .filter((group) => group.length > 0);
  if (normalized.length === 0) return "";
  if (normalized.length === 1) return serializeTagCombination(normalized[0]!);
  return JSON.stringify(normalized);
};

export const parseTagGroupsField = (value: unknown): string[][] => {
  if (value === undefined || value === null) return [[]];

  const parseFlatArray = (entries: unknown[]): string[] =>
    entries.filter((item): item is string => typeof item === "string");

  if (Array.isArray(value)) {
    if (value.length === 0) return [[]];
    if (value.every((item) => typeof item === "string")) {
      const flat = parseFlatArray(value).map((item) => item.trim()).filter(Boolean);
      return flat.length > 0 ? [flat] : [[]];
    }
    if (value.every((item) => Array.isArray(item))) {
      const groups = value
        .map((group) => parseFlatArray(group).map((item) => item.trim()).filter(Boolean))
        .filter((group) => group.length > 0);
      return groups.length > 0 ? groups : [[]];
    }
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [[]];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parseTagGroupsField(parsed);
    } catch {
      const flat = trimmed
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      return flat.length > 0 ? [flat] : [[]];
    }
  }

  return [[]];
};

export const readTagGroupsFromMetadata = (
  metadata: unknown,
  field: string,
): string[][] => {
  const record = parseMetadataRecord(metadata);
  if (!record) return [[]];
  return parseTagGroupsField(record[field]);
};

export const readBadTagGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string[][] =>
  readTagGroupsFromMetadata(metadata, storage.badLabelField);

export const readGoodTagGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string[][] =>
  readTagGroupsFromMetadata(metadata, storage.goodLabelField);

export const CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS = {
  code: "reason-code",
  priority: "priority",
} as const;

export const CLASSIFY_GOOD_TAG_REQUIRED_CATEGORY_IDS = {
  code: "quality-code",
  priority: "priority-good",
} as const;

/** Trace metadata field for auto-computed human DCG score (0–4). */
export const CLASSIFY_DCG_SCORE_METADATA_KEY = "manual_score";

const CLASSIFY_BAD_PRIORITY_TAG_SCORES: Record<string, number> = {
  p0: 0,
  p1: 1,
  p2: 2,
};

export const getSelectedTagIdInCategory = (
  group: ClassifyTagGroup,
  categoryId: string,
  tagIds: readonly string[],
): string | null => {
  const category = group.categories.find((item) => item.id === categoryId);
  if (!category) return null;

  const categoryTagIds = new Set(category.tags.map((tag) => tag.id));
  for (const tagId of tagIds) {
    if (categoryTagIds.has(tagId)) return tagId;
  }
  return null;
};

export const getBadPriorityScoreFromTagIds = (
  tagIds: readonly string[],
  group: ClassifyTagGroup | undefined = getBadTagGroup(),
): number | null => {
  if (!group) return null;

  const priorityTagId = getSelectedTagIdInCategory(
    group,
    CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.priority,
    tagIds,
  );
  if (!priorityTagId) return null;

  return CLASSIFY_BAD_PRIORITY_TAG_SCORES[priorityTagId] ?? null;
};

/**
 * Derive DCG score from valid tag groups only.
 * Bad priority wins over good. Among bad groups, use the worst (lowest) score.
 * Returns null when there are no valid bad or good groups (UI hides the value).
 */
export const computeClassifyDcgScoreFromIds = ({
  badTagGroupsIds,
  goodTagGroupsIds,
  badExplanationGroups,
  goodExplanationGroups,
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroupsIds: string[][];
  goodTagGroupsIds: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}): number | null => {
  let worstBadScore: number | null = null;

  if (badGroup) {
    badTagGroupsIds.forEach((tagIds, index) => {
      const explanation = badExplanationGroups[index] ?? "";
      if (!isValidBadTagGroupIds(tagIds, explanation, badGroup)) return;

      const score = getBadPriorityScoreFromTagIds(tagIds, badGroup);
      if (score === null) return;

      worstBadScore =
        worstBadScore === null ? score : Math.min(worstBadScore, score);
    });
  }

  if (worstBadScore !== null) return worstBadScore;

  if (goodGroup) {
    const hasValidGood = goodTagGroupsIds.some((tagIds, index) =>
      isValidGoodTagGroupIds(tagIds, goodExplanationGroups[index] ?? "", goodGroup),
    );
    if (hasValidGood) return 4;
  }

  return null;
};

export const computeClassifyDcgScoreFromLabels = ({
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}): number | null =>
  computeClassifyDcgScoreFromIds({
    badTagGroupsIds: badTagGroups.map((labels) =>
      badGroup ? tagGroupIdsFromLabels(badGroup, labels) : [],
    ),
    goodTagGroupsIds: goodTagGroups.map((labels) =>
      goodGroup ? tagGroupIdsFromLabels(goodGroup, labels) : [],
    ),
    badExplanationGroups,
    goodExplanationGroups,
    badGroup,
    goodGroup,
  });

export const computeClassifyDcgScoreFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  badGroup: ClassifyTagGroup | undefined = getBadTagGroup(),
  goodGroup: ClassifyTagGroup | undefined = getGoodTagGroup(),
): number | null => {
  const badLabelGroups = badGroup
    ? readBadTagGroupsFromMetadata(metadata, storage)
    : [];
  const goodLabelGroups = goodGroup
    ? readGoodTagGroupsFromMetadata(metadata, storage)
    : [];
  const badExplanations = badGroup
    ? readBadExplanationGroupsFromMetadata(
        metadata,
        storage,
        badLabelGroups.length,
      )
    : [];
  const goodExplanations = goodGroup
    ? readGoodExplanationGroupsFromMetadata(
        metadata,
        storage,
        goodLabelGroups.length,
      )
    : [];

  return computeClassifyDcgScoreFromIds({
    badTagGroupsIds: badLabelGroups.map((labels) =>
      badGroup ? tagGroupIdsFromLabels(badGroup, labels) : [],
    ),
    goodTagGroupsIds: goodLabelGroups.map((labels) =>
      goodGroup ? tagGroupIdsFromLabels(goodGroup, labels) : [],
    ),
    badExplanationGroups: badExplanations,
    goodExplanationGroups: goodExplanations,
    badGroup,
    goodGroup,
  });
};

/** Export fallback when a model has no valid tags and no stored score (neutral). */
export const CLASSIFY_DCG_NEUTRAL_SCORE = 3;

export const formatClassifyDcgScore = (score: number | null): string =>
  score === null ? "" : String(score);

export const resolveClassifyDcgScoreForExport = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
): string => {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return String(CLASSIFY_DCG_NEUTRAL_SCORE);
  }

  const stored = (metadata as Record<string, unknown>)[
    CLASSIFY_DCG_SCORE_METADATA_KEY
  ];
  if (typeof stored === "string" && stored.trim()) return stored.trim();
  if (typeof stored === "number" && Number.isFinite(stored)) {
    return String(stored);
  }

  const computed = computeClassifyDcgScoreFromMetadata(metadata, storage);
  if (computed !== null) return String(computed);

  return String(CLASSIFY_DCG_NEUTRAL_SCORE);
};

export const hasTagInCategory = (
  group: ClassifyTagGroup,
  categoryId: string,
  tagIds: readonly string[],
): boolean => {
  const category = group.categories.find((item) => item.id === categoryId);
  if (!category) return false;
  const categoryTagIds = new Set(category.tags.map((tag) => tag.id));
  return tagIds.some((tagId) => categoryTagIds.has(tagId));
};

/** A valid bad tag group: reason code + P0/P1/P2 + non-empty explanation. */
export const isValidBadTagGroupIds = (
  tagIds: readonly string[],
  explanation: string,
  group: ClassifyTagGroup | undefined = getBadTagGroup(),
): boolean => {
  if (!group) return false;
  return isValidClassifyTagGroupIds({
    group,
    tagIds,
    codeCategoryId: CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.code,
    priorityCategoryId: CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.priority,
    explanation,
  });
};

/** A valid tag group includes code + priority tags and a non-empty explanation. */
export const isValidClassifyTagGroupIds = ({
  group,
  tagIds,
  codeCategoryId,
  priorityCategoryId,
  explanation,
}: {
  group: ClassifyTagGroup;
  tagIds: readonly string[];
  codeCategoryId: string;
  priorityCategoryId: string;
  explanation: string;
}): boolean => {
  if (!explanation.trim()) return false;
  if (!hasTagInCategory(group, codeCategoryId, tagIds)) return false;
  if (!hasTagInCategory(group, priorityCategoryId, tagIds)) return false;
  return true;
};

export const isValidGoodTagGroupIds = (
  tagIds: readonly string[],
  explanation: string,
  group: ClassifyTagGroup | undefined = getGoodTagGroup(),
): boolean => {
  if (!group) return false;
  return isValidClassifyTagGroupIds({
    group,
    tagIds,
    codeCategoryId: CLASSIFY_GOOD_TAG_REQUIRED_CATEGORY_IDS.code,
    priorityCategoryId: CLASSIFY_GOOD_TAG_REQUIRED_CATEGORY_IDS.priority,
    explanation,
  });
};

export type ValidClassifySideGroups = {
  tagGroups: string[][];
  explanationGroups: string[];
};

export const filterValidBadTagGroupsForPersist = ({
  tagGroupsIds,
  explanationGroups,
  group = getBadTagGroup(),
}: {
  tagGroupsIds: string[][];
  explanationGroups: string[];
  group?: ClassifyTagGroup;
}): ValidClassifySideGroups => {
  if (!group) return { tagGroups: [], explanationGroups: [] };

  const tagGroups: string[][] = [];
  const validExplanations: string[] = [];

  tagGroupsIds.forEach((tagIds, index) => {
    const explanation = explanationGroups[index] ?? "";
    if (!isValidBadTagGroupIds(tagIds, explanation, group)) return;
    tagGroups.push(tagLabelsFromIds(group, tagIds));
    validExplanations.push(explanation.trim());
  });

  return { tagGroups, explanationGroups: validExplanations };
};

export const filterValidGoodTagGroupsForPersist = ({
  tagGroupsIds,
  explanationGroups,
  group = getGoodTagGroup(),
}: {
  tagGroupsIds: string[][];
  explanationGroups: string[];
  group?: ClassifyTagGroup;
}): ValidClassifySideGroups => {
  if (!group) return { tagGroups: [], explanationGroups: [] };

  const tagGroups: string[][] = [];
  const validExplanations: string[] = [];

  tagGroupsIds.forEach((tagIds, index) => {
    const explanation = explanationGroups[index] ?? "";
    if (!isValidGoodTagGroupIds(tagIds, explanation, group)) return;
    tagGroups.push(tagLabelsFromIds(group, tagIds));
    validExplanations.push(explanation.trim());
  });

  return { tagGroups, explanationGroups: validExplanations };
};

export const filterValidClassifyGroupsForPersist = ({
  badTagGroupsIds,
  goodTagGroupsIds,
  badExplanationGroups,
  goodExplanationGroups,
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroupsIds: string[][];
  goodTagGroupsIds: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}) => {
  const bad = filterValidBadTagGroupsForPersist({
    tagGroupsIds: badTagGroupsIds,
    explanationGroups: badExplanationGroups,
    group: badGroup,
  });
  const good = filterValidGoodTagGroupsForPersist({
    tagGroupsIds: goodTagGroupsIds,
    explanationGroups: goodExplanationGroups,
    group: goodGroup,
  });
  return {
    badTagGroups: bad.tagGroups,
    goodTagGroups: good.tagGroups,
    badExplanationGroups: bad.explanationGroups,
    goodExplanationGroups: good.explanationGroups,
  };
};

export const filterValidClassifyGroupsFromLabels = ({
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}) =>
  filterValidClassifyGroupsForPersist({
    badTagGroupsIds: badTagGroups.map((labels) =>
      badGroup ? tagGroupIdsFromLabels(badGroup, labels) : [],
    ),
    goodTagGroupsIds: goodTagGroups.map((labels) =>
      goodGroup ? tagGroupIdsFromLabels(goodGroup, labels) : [],
    ),
    badExplanationGroups,
    goodExplanationGroups,
    badGroup,
    goodGroup,
  });

export const countValidClassifyTagGroupsFromIds = ({
  badTagGroupsIds,
  goodTagGroupsIds,
  badExplanationGroups,
  goodExplanationGroups,
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroupsIds: string[][];
  goodTagGroupsIds: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}): number => {
  let count = 0;

  if (badGroup) {
    badTagGroupsIds.forEach((tagIds, index) => {
      if (isValidBadTagGroupIds(tagIds, badExplanationGroups[index] ?? "", badGroup)) {
        count += 1;
      }
    });
  }

  if (goodGroup) {
    goodTagGroupsIds.forEach((tagIds, index) => {
      if (
        isValidGoodTagGroupIds(tagIds, goodExplanationGroups[index] ?? "", goodGroup)
      ) {
        count += 1;
      }
    });
  }

  return count;
};

export const countValidHumanTagGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  badGroup: ClassifyTagGroup | undefined = getBadTagGroup(),
  goodGroup: ClassifyTagGroup | undefined = getGoodTagGroup(),
): number => {
  if (!badGroup && !goodGroup) return 0;

  const badLabelGroups = badGroup
    ? readBadTagGroupsFromMetadata(metadata, storage)
    : [];
  const goodLabelGroups = goodGroup
    ? readGoodTagGroupsFromMetadata(metadata, storage)
    : [];
  const badExplanations = badGroup
    ? readBadExplanationGroupsFromMetadata(
        metadata,
        storage,
        badLabelGroups.length,
      )
    : [];
  const goodExplanations = goodGroup
    ? readGoodExplanationGroupsFromMetadata(
        metadata,
        storage,
        goodLabelGroups.length,
      )
    : [];

  return countValidClassifyTagGroupsFromIds({
    badTagGroupsIds: badLabelGroups.map((labels) =>
      tagGroupIdsFromLabels(badGroup!, labels),
    ),
    goodTagGroupsIds: goodLabelGroups.map((labels) =>
      tagGroupIdsFromLabels(goodGroup!, labels),
    ),
    badExplanationGroups: badExplanations,
    goodExplanationGroups: goodExplanations,
    badGroup,
    goodGroup,
  });
};

/** Count only complete (valid) human tag groups in metadata. */
export const countHumanTagGroupsFromMetadata = countValidHumanTagGroupsFromMetadata;

export type ValidClassifyAnnotationGroup = {
  tags: string[];
  explanation: string;
};

export const readValidBadAnnotationGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  group: ClassifyTagGroup | undefined = getBadTagGroup(),
): ValidClassifyAnnotationGroup[] => {
  if (!group) return [];

  const labelGroups = readBadTagGroupsFromMetadata(metadata, storage);
  const explanations = readBadExplanationGroupsFromMetadata(
    metadata,
    storage,
    labelGroups.length,
  );

  return labelGroups.flatMap((labels, index) => {
    const tagIds = tagGroupIdsFromLabels(group, labels);
    const explanation = explanations[index] ?? "";
    if (!isValidBadTagGroupIds(tagIds, explanation, group)) return [];
    return [
      {
        tags: tagLabelsFromIds(group, tagIds),
        explanation: explanation.trim(),
      },
    ];
  });
};

export const readValidGoodAnnotationGroupsFromMetadata = (
  metadata: unknown,
  storage: ClassifyLabelStorage = getClassifyLabelStorage(),
  group: ClassifyTagGroup | undefined = getGoodTagGroup(),
): ValidClassifyAnnotationGroup[] => {
  if (!group) return [];

  const labelGroups = readGoodTagGroupsFromMetadata(metadata, storage);
  const explanations = readGoodExplanationGroupsFromMetadata(
    metadata,
    storage,
    labelGroups.length,
  );

  return labelGroups.flatMap((labels, index) => {
    const tagIds = tagGroupIdsFromLabels(group, labels);
    const explanation = explanations[index] ?? "";
    if (!isValidGoodTagGroupIds(tagIds, explanation, group)) return [];
    return [
      {
        tags: tagLabelsFromIds(group, tagIds),
        explanation: explanation.trim(),
      },
    ];
  });
};

export const tagGroupIdsFromLabels = (
  group: ClassifyTagGroup,
  labels: string[],
): string[] => tagIdsFromLabels(group, labels);

export const tagGroupsIdsFromLabels = (
  group: ClassifyTagGroup,
  labelGroups: string[][],
): string[][] =>
  labelGroups.map((labels) => tagGroupIdsFromLabels(group, labels));

export const tagGroupsLabelsFromIds = (
  group: ClassifyTagGroup,
  tagGroupIds: string[][],
): string[][] =>
  tagGroupIds.map((tagIds) => tagLabelsFromIds(group, tagIds));

export const buildClassifyMetadataPatch = ({
  badTagGroups,
  goodTagGroups,
  badExplanationGroups,
  goodExplanationGroups,
  storage = getClassifyLabelStorage(),
  badGroup = getBadTagGroup(),
  goodGroup = getGoodTagGroup(),
}: {
  badTagGroups: string[][];
  goodTagGroups: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
  storage?: ClassifyLabelStorage;
  badGroup?: ClassifyTagGroup;
  goodGroup?: ClassifyTagGroup;
}): Record<string, string> => {
  const dcgScore = computeClassifyDcgScoreFromLabels({
    badTagGroups,
    goodTagGroups,
    badExplanationGroups,
    goodExplanationGroups,
    badGroup,
    goodGroup,
  });

  return {
    [storage.badLabelField]: serializeTagGroups(badTagGroups),
    [storage.goodLabelField]: serializeTagGroups(goodTagGroups),
    [storage.badExplanationField]: serializeExplanationGroups(
      badExplanationGroups,
    ),
    [storage.goodExplanationField]: serializeExplanationGroups(
      goodExplanationGroups,
    ),
    [CLASSIFY_DCG_SCORE_METADATA_KEY]: formatClassifyDcgScore(dcgScore),
  };
};

export const formatTagCombination = (tags: string[]): string =>
  tags.join(", ");
