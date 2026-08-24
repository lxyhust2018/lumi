import type {
  ClassifyTagGroup,
  CustomClassifyTag,
} from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";

export const slugifyClassifyKey = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/gi, "-")
    .replace(/^-+|-+$/g, "") || "item";

export const createCustomTagId = ({
  groupId,
  categoryId,
  label,
}: {
  groupId: string;
  categoryId: string;
  label: string;
}): string =>
  `custom-${groupId}-${categoryId}-${slugifyClassifyKey(label)}`;

export const mergeCustomTagsIntoGroup = (
  group: ClassifyTagGroup,
  customTags: CustomClassifyTag[],
): ClassifyTagGroup => {
  const groupTags = customTags.filter((tag) => tag.groupId === group.id);
  if (groupTags.length === 0) return group;

  const categories = group.categories.map((category) => ({
    ...category,
    tags: [...category.tags],
  }));

  const staticCategoryIds = new Set(categories.map((category) => category.id));
  const existingLabels = new Set(
    categories.flatMap((category) => category.tags.map((tag) => tag.label)),
  );

  for (const customTag of groupTags) {
    if (existingLabels.has(customTag.label)) {
      continue;
    }

    // Only append to existing static categories — never create a third layer.
    const category = categories.find((item) => item.id === customTag.categoryId);
    if (!category || !staticCategoryIds.has(customTag.categoryId)) {
      continue;
    }

    category.tags.push({
      id: customTag.id,
      label: customTag.label,
      description: customTag.description || undefined,
    });
    existingLabels.add(customTag.label);
  }

  return { ...group, categories };
};

/** Legacy browser-only storage key — used once to migrate into project metadata. */
export const getLegacyCustomClassifyTagsStorageKey = (projectId: string) =>
  `lumi:classify-custom-tags:${projectId}`;

export const loadLegacyCustomClassifyTags = (
  projectId: string,
): CustomClassifyTag[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(
      getLegacyCustomClassifyTagsStorageKey(projectId),
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomClassifyTag =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as CustomClassifyTag).id === "string" &&
        typeof (item as CustomClassifyTag).groupId === "string" &&
        typeof (item as CustomClassifyTag).categoryId === "string" &&
        typeof (item as CustomClassifyTag).categoryTitle === "string" &&
        typeof (item as CustomClassifyTag).label === "string",
    );
  } catch {
    return [];
  }
};

export const clearLegacyCustomClassifyTags = (projectId: string) => {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(getLegacyCustomClassifyTagsStorageKey(projectId));
};
