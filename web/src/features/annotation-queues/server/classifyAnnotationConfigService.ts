import type { PrismaClient } from "@langfuse/shared/src/db";
import {
  CustomClassifyTagsSchema,
  type CustomClassifyTag,
} from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";
import {
  createCustomTagId,
  slugifyClassifyKey,
} from "@/src/features/annotation-queues/lib/customClassifyTags";
import {
  CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS,
  getBadTagGroup,
  getClassifyLabelTreeConfig,
  getGoodTagGroup,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";

/** Editor may only extend bad-tag layer 1 (reason codes). */
export const CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET = {
  groupId: "bad",
  categoryId: CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.code,
} as const;

/** Namespace inside Project.metadata — only read/written by classify annotation APIs. */
export const CLASSIFY_CUSTOM_TAGS_METADATA_KEY = "lumiClassifyCustomTags";

const parseProjectMetadata = (metadata: unknown): Record<string, unknown> => {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata as Record<string, unknown>;
  }
  return {};
};

export const parseClassifyCustomTags = (
  metadata: unknown,
): CustomClassifyTag[] => {
  const projectMetadata = parseProjectMetadata(metadata);
  const raw = projectMetadata[CLASSIFY_CUSTOM_TAGS_METADATA_KEY];
  const parsed = CustomClassifyTagsSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
};

const assertValidGroupId = (groupId: string) => {
  const config = getClassifyLabelTreeConfig();
  const badGroup = getBadTagGroup(config);
  const goodGroup = getGoodTagGroup(config);
  const validIds = [badGroup?.id, goodGroup?.id].filter(Boolean);
  if (!validIds.includes(groupId)) {
    throw new Error("Invalid classify tag group.");
  }
  return { badGroup, goodGroup };
};

const getStaticGroupById = (groupId: string) => {
  const { badGroup, goodGroup } = assertValidGroupId(groupId);
  if (badGroup?.id === groupId) return badGroup;
  if (goodGroup?.id === groupId) return goodGroup;
  throw new Error("Invalid classify tag group.");
};

export const getClassifyCustomTags = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<CustomClassifyTag[]> => {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { metadata: true },
  });

  if (!project) {
    throw new Error("Project not found.");
  }

  return parseClassifyCustomTags(project.metadata);
};

export const addClassifyCustomTag = async ({
  prisma,
  projectId,
  createdByUserId,
  groupId,
  categoryId,
  categoryTitle,
  label,
  description,
}: {
  prisma: PrismaClient;
  projectId: string;
  createdByUserId: string;
  groupId: string;
  categoryId?: string;
  categoryTitle: string;
  label: string;
  description: string;
}): Promise<CustomClassifyTag> => {
  assertValidGroupId(groupId);
  const staticGroup = getStaticGroupById(groupId);

  const normalizedLabel = label.trim();
  const normalizedDescription = description.trim();
  const resolvedCategoryId =
    categoryId?.trim() || slugifyClassifyKey(categoryTitle.trim());

  if (groupId !== CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.groupId) {
    throw new Error("Editor 只能为坏标签第一层原因码添加选项。");
  }
  if (resolvedCategoryId !== CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.categoryId) {
    throw new Error("Editor 只能为坏标签第一层原因码添加选项，不能修改优先级层。");
  }
  if (!normalizedLabel) {
    throw new Error("标签名不能为空。");
  }
  if (!normalizedDescription) {
    throw new Error("标签描述不能为空。");
  }

  const staticCategory = staticGroup.categories.find(
    (category) => category.id === resolvedCategoryId,
  );
  if (!staticCategory) {
    throw new Error("原因码种类不存在。");
  }

  const staticReasonCodeLabels = new Set(
    staticCategory.tags.map((tag) => tag.label),
  );
  if (staticReasonCodeLabels.has(normalizedLabel)) {
    throw new Error("该标签名已在默认原因码中存在，请直接在选择器里使用。");
  }

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { metadata: true },
    });

    if (!project) {
      throw new Error("Project not found.");
    }

    const metadata = parseProjectMetadata(project.metadata);
    const existingTags = parseClassifyCustomTags(metadata);

    if (
      existingTags.some(
        (tag) =>
          tag.groupId === groupId &&
          tag.categoryId === resolvedCategoryId &&
          tag.label === normalizedLabel,
      )
    ) {
      throw new Error("该标签已存在，无法重复添加。");
    }

    const nextTag: CustomClassifyTag = {
      id: createCustomTagId({
        groupId,
        categoryId: resolvedCategoryId,
        label: normalizedLabel,
      }),
      groupId,
      categoryId: resolvedCategoryId,
      categoryTitle: staticCategory.title,
      label: normalizedLabel,
      description: normalizedDescription,
      createdAt: new Date().toISOString(),
      createdByUserId,
    };

    await tx.project.update({
      where: { id: projectId },
      data: {
        metadata: {
          ...metadata,
          [CLASSIFY_CUSTOM_TAGS_METADATA_KEY]: [...existingTags, nextTag],
        },
      },
    });

    return nextTag;
  });
};

export const deleteClassifyCustomTag = async ({
  prisma,
  projectId,
  tagId,
}: {
  prisma: PrismaClient;
  projectId: string;
  tagId: string;
}): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { metadata: true },
    });

    if (!project) {
      throw new Error("Project not found.");
    }

    const metadata = parseProjectMetadata(project.metadata);
    const existingTags = parseClassifyCustomTags(metadata);
    const nextTags = existingTags.filter((tag) => tag.id !== tagId);

    if (nextTags.length === existingTags.length) {
      throw new Error("未找到要删除的自定义标签。");
    }

    await tx.project.update({
      where: { id: projectId },
      data: {
        metadata: {
          ...metadata,
          [CLASSIFY_CUSTOM_TAGS_METADATA_KEY]: nextTags,
        },
      },
    });
  });
};

export const deleteOrphanClassifyCustomTags = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<number> => {
  const config = getClassifyLabelTreeConfig();
  const badGroup = getBadTagGroup(config);
  const reasonCategory = badGroup?.categories.find(
    (category) => category.id === CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.categoryId,
  );
  const staticReasonCodeLabels = new Set(
    reasonCategory?.tags.map((tag) => tag.label) ?? [],
  );

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { metadata: true },
    });

    if (!project) {
      throw new Error("Project not found.");
    }

    const metadata = parseProjectMetadata(project.metadata);
    const existingTags = parseClassifyCustomTags(metadata);
    const nextTags = existingTags.filter(
      (tag) =>
        tag.groupId === CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.groupId &&
        tag.categoryId === CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.categoryId &&
        !staticReasonCodeLabels.has(tag.label),
    );
    const removedCount = existingTags.length - nextTags.length;

    if (removedCount === 0) {
      return 0;
    }

    await tx.project.update({
      where: { id: projectId },
      data: {
        metadata: {
          ...metadata,
          [CLASSIFY_CUSTOM_TAGS_METADATA_KEY]: nextTags,
        },
      },
    });

    return removedCount;
  });
};
