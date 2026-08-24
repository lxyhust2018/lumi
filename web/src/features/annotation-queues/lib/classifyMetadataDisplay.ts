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

export const LLM_JUDGE_METADATA_KEYS = ["auto_label", "auto_score"] as const;

/** Tag + explanation fields edited in Annotate — shown in HumanAnnotation panel instead. */
export const CLASSIFY_ANNOTATION_TAG_METADATA_KEYS = [
  "manual_label",
  "manual_label2",
] as const;

export const CLASSIFY_ANNOTATION_EXPLANATION_METADATA_KEYS = [
  "manual_label_explanation",
  "manual_label2_explanation",
] as const;

/** @deprecated Use CLASSIFY_ANNOTATION_TAG_METADATA_KEYS */
export const CLASSIFY_ANNOTATION_METADATA_KEYS =
  CLASSIFY_ANNOTATION_TAG_METADATA_KEYS;

export const CLASSIFY_MIDDLE_METADATA_OMIT_KEYS = [
  ...LLM_JUDGE_METADATA_KEYS,
  ...CLASSIFY_ANNOTATION_TAG_METADATA_KEYS,
  ...CLASSIFY_ANNOTATION_EXPLANATION_METADATA_KEYS,
  "manual_score",
] as const;

export const omitMetadataKeys = (
  metadata: unknown,
  keys: readonly string[],
): unknown => {
  const record = parseMetadataRecord(metadata);
  if (!record) return metadata;

  const next = { ...record };
  for (const key of keys) {
    delete next[key];
  }
  return next;
};
