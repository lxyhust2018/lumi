import { useCallback, useEffect, useMemo, useRef } from "react";
import { api } from "@/src/utils/api";
import type {
  ClassifyTagGroup,
  CustomClassifyTag,
} from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";
import {
  CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS,
  getBadTagGroup,
  getClassifyLabelTreeConfig,
  getGoodTagGroup,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";
import {
  clearLegacyCustomClassifyTags,
  loadLegacyCustomClassifyTags,
  mergeCustomTagsIntoGroup,
} from "@/src/features/annotation-queues/lib/customClassifyTags";

type UseCustomClassifyTagsOptions = {
  canEdit?: boolean;
};

type UseCustomClassifyTagsResult = {
  customTags: CustomClassifyTag[];
  badGroup: ClassifyTagGroup | undefined;
  goodGroup: ClassifyTagGroup | undefined;
  addBadReasonCode: (input: {
    label: string;
    description: string;
  }) => Promise<CustomClassifyTag>;
  deleteCustomTag: (tagId: string) => Promise<void>;
  isLoading: boolean;
  isAdding: boolean;
  isDeleting: boolean;
};

export function useCustomClassifyTags(
  projectId: string,
  { canEdit = false }: UseCustomClassifyTagsOptions = {},
): UseCustomClassifyTagsResult {
  const utils = api.useUtils();
  const migrationStartedRef = useRef(false);
  const cleanupStartedRef = useRef(false);

  const customTagsQuery = api.classifyAnnotation.customTags.useQuery(
    { projectId },
    {
      staleTime: 30_000,
    },
  );

  const addBadReasonCodeMutation =
    api.classifyAnnotation.addBadReasonCodeTag.useMutation({
      onSuccess: async () => {
        await utils.classifyAnnotation.customTags.invalidate({ projectId });
      },
    });

  const deleteCustomTagMutation =
    api.classifyAnnotation.deleteCustomTag.useMutation({
      onSuccess: async () => {
        await utils.classifyAnnotation.customTags.invalidate({ projectId });
      },
    });

  const cleanupOrphanCustomTagsMutation =
    api.classifyAnnotation.cleanupOrphanCustomTags.useMutation({
      onSuccess: async () => {
        await utils.classifyAnnotation.customTags.invalidate({ projectId });
      },
    });

  const customTags = customTagsQuery.data ?? [];

  useEffect(() => {
    if (!canEdit || cleanupStartedRef.current || !customTagsQuery.isSuccess) {
      return;
    }

    cleanupStartedRef.current = true;
    void cleanupOrphanCustomTagsMutation
      .mutateAsync({ projectId })
      .catch(() => undefined);
  }, [
    canEdit,
    cleanupOrphanCustomTagsMutation,
    customTagsQuery.isSuccess,
    projectId,
  ]);

  useEffect(() => {
    if (
      !canEdit ||
      migrationStartedRef.current ||
      !customTagsQuery.isSuccess ||
      customTags.length > 0
    ) {
      return;
    }

    const legacyTags = loadLegacyCustomClassifyTags(projectId);
    if (legacyTags.length === 0) return;

    migrationStartedRef.current = true;

    void (async () => {
      for (const tag of legacyTags) {
        if (
          tag.groupId !== "bad" ||
          tag.categoryId !== CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.code
        ) {
          continue;
        }
        try {
          await addBadReasonCodeMutation.mutateAsync({
            projectId,
            label: tag.label,
            description: tag.description ?? "",
          });
        } catch {
          // Skip duplicates or invalid legacy rows during one-time migration.
        }
      }
      clearLegacyCustomClassifyTags(projectId);
      await utils.classifyAnnotation.customTags.invalidate({ projectId });
    })();
  }, [
    addBadReasonCodeMutation,
    canEdit,
    customTags.length,
    customTagsQuery.isSuccess,
    projectId,
    utils.classifyAnnotation.customTags,
  ]);

  const labelConfig = useMemo(() => getClassifyLabelTreeConfig(), []);
  const baseBadGroup = useMemo(() => getBadTagGroup(labelConfig), [labelConfig]);
  const baseGoodGroup = useMemo(
    () => getGoodTagGroup(labelConfig),
    [labelConfig],
  );

  const badGroup = useMemo(
    () =>
      baseBadGroup
        ? mergeCustomTagsIntoGroup(baseBadGroup, customTags)
        : undefined,
    [baseBadGroup, customTags],
  );

  const goodGroup = useMemo(
    () =>
      baseGoodGroup
        ? mergeCustomTagsIntoGroup(baseGoodGroup, customTags)
        : undefined,
    [baseGoodGroup, customTags],
  );

  const addBadReasonCode = useCallback(
    async (input: { label: string; description: string }) => {
      return addBadReasonCodeMutation.mutateAsync({
        projectId,
        label: input.label,
        description: input.description,
      });
    },
    [addBadReasonCodeMutation, projectId],
  );

  const deleteCustomTag = useCallback(
    async (tagId: string) => {
      await deleteCustomTagMutation.mutateAsync({ projectId, tagId });
    },
    [deleteCustomTagMutation, projectId],
  );

  return {
    customTags,
    badGroup,
    goodGroup,
    addBadReasonCode,
    deleteCustomTag,
    isLoading: customTagsQuery.isLoading,
    isAdding: addBadReasonCodeMutation.isPending,
    isDeleting: deleteCustomTagMutation.isPending,
  };
}

export type { CustomClassifyTag };
