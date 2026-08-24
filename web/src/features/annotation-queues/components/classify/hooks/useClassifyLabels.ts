import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/src/utils/api";
import { useV4Beta } from "@/src/features/events/hooks/useV4Beta";
import {
  alignExplanationGroups,
  buildClassifyMetadataPatch,
  computeClassifyDcgScoreFromIds,
  countValidClassifyTagGroupsFromIds,
  filterValidClassifyGroupsForPersist,
  getBadTagGroup,
  getClassifyLabelStorage,
  getGoodTagGroup,
  readBadExplanationGroupsFromMetadata,
  readBadTagGroupsFromMetadata,
  readGoodExplanationGroupsFromMetadata,
  readGoodTagGroupsFromMetadata,
  tagGroupsIdsFromLabels,
  tagGroupsLabelsFromIds,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";
import { patchClassifyMetadataInClientCache } from "@/src/features/annotation-queues/lib/patchClassifyMetadataCache";

type UseClassifyLabelsParams = {
  projectId: string;
  queueId: string;
  traceId: string;
  observationId?: string;
  metadata: unknown;
  canEdit: boolean;
  badGroup?: ReturnType<typeof getBadTagGroup>;
  goodGroup?: ReturnType<typeof getGoodTagGroup>;
  onTagGroupCountChange?: (count: number) => void;
  onDcgScoreChange?: (score: number | null) => void;
};

type PersistState = {
  badTagGroupsIds: string[][];
  goodTagGroupsIds: string[][];
  badExplanationGroups: string[];
  goodExplanationGroups: string[];
};

const ensureAtLeastOneGroup = (groups: string[][]): string[][] =>
  groups.length > 0 ? groups : [[]];

const EXPLANATION_SAVE_DEBOUNCE_MS = 500;

export function useClassifyLabels({
  projectId,
  queueId,
  traceId,
  observationId,
  metadata,
  canEdit,
  badGroup: badGroupOverride,
  goodGroup: goodGroupOverride,
  onTagGroupCountChange,
  onDcgScoreChange,
}: UseClassifyLabelsParams) {
  const { isBetaEnabled } = useV4Beta();
  const storage = useMemo(() => getClassifyLabelStorage(), []);
  const badGroup = useMemo(
    () => badGroupOverride ?? getBadTagGroup(),
    [badGroupOverride],
  );
  const goodGroup = useMemo(
    () => goodGroupOverride ?? getGoodTagGroup(),
    [goodGroupOverride],
  );
  const utils = api.useUtils();

  const savedBadGroups = useMemo(
    () => readBadTagGroupsFromMetadata(metadata, storage),
    [metadata, storage],
  );
  const savedGoodGroups = useMemo(
    () => readGoodTagGroupsFromMetadata(metadata, storage),
    [metadata, storage],
  );
  const savedBadExplanationGroups = useMemo(
    () =>
      readBadExplanationGroupsFromMetadata(
        metadata,
        storage,
        savedBadGroups.length,
      ),
    [metadata, storage, savedBadGroups.length],
  );
  const savedGoodExplanationGroups = useMemo(
    () =>
      readGoodExplanationGroupsFromMetadata(
        metadata,
        storage,
        savedGoodGroups.length,
      ),
    [metadata, storage, savedGoodGroups.length],
  );

  const [badTagGroupsIds, setBadTagGroupsIds] = useState<string[][]>(() =>
    badGroup
      ? ensureAtLeastOneGroup(tagGroupsIdsFromLabels(badGroup, savedBadGroups))
      : [[]],
  );
  const [goodTagGroupsIds, setGoodTagGroupsIds] = useState<string[][]>(() =>
    goodGroup
      ? ensureAtLeastOneGroup(tagGroupsIdsFromLabels(goodGroup, savedGoodGroups))
      : [[]],
  );
  const [badExplanationGroups, setBadExplanationGroups] = useState<string[]>(
    () => alignExplanationGroups(savedBadExplanationGroups, savedBadGroups.length),
  );
  const [goodExplanationGroups, setGoodExplanationGroups] = useState<string[]>(
    () =>
      alignExplanationGroups(savedGoodExplanationGroups, savedGoodGroups.length),
  );

  const hydratedTraceIdRef = useRef<string | null>(null);
  const traceIdRef = useRef(traceId);
  traceIdRef.current = traceId;
  const persistStateRef = useRef<PersistState>({
    badTagGroupsIds,
    goodTagGroupsIds,
    badExplanationGroups,
    goodExplanationGroups,
  });
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());
  const [hasPendingExplanationSave, setHasPendingExplanationSave] = useState(false);

  const tagGroupCount = useMemo(
    () =>
      countValidClassifyTagGroupsFromIds({
        badTagGroupsIds,
        goodTagGroupsIds,
        badExplanationGroups,
        goodExplanationGroups,
        badGroup,
        goodGroup,
      }),
    [
      badTagGroupsIds,
      goodTagGroupsIds,
      badExplanationGroups,
      goodExplanationGroups,
      badGroup,
      goodGroup,
    ],
  );

  const dcgScore = useMemo(
    () =>
      computeClassifyDcgScoreFromIds({
        badTagGroupsIds,
        goodTagGroupsIds,
        badExplanationGroups,
        goodExplanationGroups,
        badGroup,
        goodGroup,
      }),
    [
      badTagGroupsIds,
      goodTagGroupsIds,
      badExplanationGroups,
      goodExplanationGroups,
      badGroup,
      goodGroup,
    ],
  );

  const onTagGroupCountChangeRef = useRef(onTagGroupCountChange);
  onTagGroupCountChangeRef.current = onTagGroupCountChange;

  const onDcgScoreChangeRef = useRef(onDcgScoreChange);
  onDcgScoreChangeRef.current = onDcgScoreChange;

  useEffect(() => {
    onTagGroupCountChangeRef.current?.(tagGroupCount);
  }, [tagGroupCount]);

  useEffect(() => {
    onDcgScoreChangeRef.current?.(dcgScore);
  }, [dcgScore]);

  persistStateRef.current = {
    badTagGroupsIds,
    goodTagGroupsIds,
    badExplanationGroups,
    goodExplanationGroups,
  };

  // Hydrate local state only when switching traces — not after every server refetch.
  useEffect(() => {
    if (hydratedTraceIdRef.current === traceId) return;

    hydratedTraceIdRef.current = traceId;

    const nextBadGroups = badGroup
      ? ensureAtLeastOneGroup(tagGroupsIdsFromLabels(badGroup, savedBadGroups))
      : [[]];
    const nextGoodGroups = goodGroup
      ? ensureAtLeastOneGroup(
          tagGroupsIdsFromLabels(goodGroup, savedGoodGroups),
        )
      : [[]];

    setBadTagGroupsIds(nextBadGroups);
    setGoodTagGroupsIds(nextGoodGroups);
    setBadExplanationGroups(
      alignExplanationGroups(savedBadExplanationGroups, nextBadGroups.length),
    );
    setGoodExplanationGroups(
      alignExplanationGroups(savedGoodExplanationGroups, nextGoodGroups.length),
    );
  }, [
    badGroup,
    goodGroup,
    savedBadExplanationGroups,
    savedBadGroups,
    savedGoodExplanationGroups,
    savedGoodGroups,
    traceId,
  ]);

  const saveMutation = api.classifyAnnotation.saveLabels.useMutation({
    onSuccess: (data, variables) => {
      patchClassifyMetadataInClientCache({
        utils,
        projectId: variables.projectId,
        traceId: variables.traceId,
        metadataPatch: buildClassifyMetadataPatch({
          badTagGroups: data.badTagGroups,
          goodTagGroups: data.goodTagGroups,
          badExplanationGroups: data.badExplanationGroups,
          goodExplanationGroups: data.goodExplanationGroups,
          storage,
        }),
        isBetaEnabled,
      });
    },
  });

  const selectedBadTags = useMemo(
    () =>
      badGroup
        ? tagGroupsLabelsFromIds(badGroup, badTagGroupsIds).flat()
        : [],
    [badGroup, badTagGroupsIds],
  );
  const selectedGoodTags = useMemo(
    () =>
      goodGroup
        ? tagGroupsLabelsFromIds(goodGroup, goodTagGroupsIds).flat()
        : [],
    [goodGroup, goodTagGroupsIds],
  );

  const runPersist = useCallback(
    async (targetTraceId: string = traceIdRef.current) => {
      if (!canEdit) return;

      const {
        badTagGroupsIds: nextBadTagGroupsIds,
        goodTagGroupsIds: nextGoodTagGroupsIds,
        badExplanationGroups: nextBadExplanationGroups,
        goodExplanationGroups: nextGoodExplanationGroups,
      } = persistStateRef.current;

      const alignedBadExplanations = alignExplanationGroups(
        nextBadExplanationGroups,
        nextBadTagGroupsIds.length,
      );
      const alignedGoodExplanations = alignExplanationGroups(
        nextGoodExplanationGroups,
        nextGoodTagGroupsIds.length,
      );

      const {
        badTagGroups,
        goodTagGroups,
        badExplanationGroups,
        goodExplanationGroups,
      } = filterValidClassifyGroupsForPersist({
        badTagGroupsIds: nextBadTagGroupsIds,
        goodTagGroupsIds: nextGoodTagGroupsIds,
        badExplanationGroups: alignedBadExplanations,
        goodExplanationGroups: alignedGoodExplanations,
        badGroup,
        goodGroup,
      });

      await saveMutation.mutateAsync({
        projectId,
        queueId,
        traceId: targetTraceId,
        observationId,
        badTagGroups,
        goodTagGroups,
        badExplanationGroups,
        goodExplanationGroups,
      });
    },
    [
      badGroup,
      canEdit,
      goodGroup,
      observationId,
      projectId,
      queueId,
      saveMutation,
    ],
  );

  const enqueuePersist = useCallback(
    (targetTraceId: string = traceIdRef.current) => {
      persistChainRef.current = persistChainRef.current
        .then(() => runPersist(targetTraceId))
        .catch(() => undefined);
      return persistChainRef.current;
    },
    [runPersist],
  );

  const clearPersistTimer = useCallback(() => {
    if (!persistTimerRef.current) return;
    clearTimeout(persistTimerRef.current);
    persistTimerRef.current = null;
    setHasPendingExplanationSave(false);
  }, []);

  const schedulePersist = useCallback(
    (delayMs: number) => {
      clearPersistTimer();
      if (!canEdit) return;
      setHasPendingExplanationSave(true);
      persistTimerRef.current = setTimeout(() => {
        persistTimerRef.current = null;
        setHasPendingExplanationSave(false);
        void enqueuePersist();
      }, delayMs);
    },
    [canEdit, clearPersistTimer, enqueuePersist],
  );

  const flushPersist = useCallback(async () => {
    clearPersistTimer();
    await enqueuePersist();
  }, [clearPersistTimer, enqueuePersist]);

  useEffect(() => {
    const activeTraceId = traceId;
    return () => {
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
        setHasPendingExplanationSave(false);
        void enqueuePersist(activeTraceId);
      }
    };
  }, [enqueuePersist, traceId]);

  const selectBadTagInCategory = useCallback(
    async (groupIndex: number, categoryId: string, tagId: string) => {
      if (!canEdit || !badGroup) return;
      const category = badGroup.categories.find((item) => item.id === categoryId);
      if (!category) return;

      const categoryTagIds = new Set(category.tags.map((tag) => tag.id));
      const nextBadTagGroupsIds = badTagGroupsIds.map((groupTagIds, index) => {
        if (index !== groupIndex) return groupTagIds;
        return [
          ...groupTagIds.filter((id) => !categoryTagIds.has(id)),
          tagId,
        ];
      });
      setBadTagGroupsIds(nextBadTagGroupsIds);
      persistStateRef.current = {
        ...persistStateRef.current,
        badTagGroupsIds: nextBadTagGroupsIds,
      };
      await flushPersist();
    },
    [badGroup, badTagGroupsIds, canEdit, flushPersist],
  );

  const selectGoodTagInCategory = useCallback(
    async (groupIndex: number, categoryId: string, tagId: string) => {
      if (!canEdit || !goodGroup) return;
      const category = goodGroup.categories.find(
        (item) => item.id === categoryId,
      );
      if (!category) return;

      const categoryTagIds = new Set(category.tags.map((tag) => tag.id));
      const nextGoodTagGroupsIds = goodTagGroupsIds.map((groupTagIds, index) => {
        if (index !== groupIndex) return groupTagIds;
        return [
          ...groupTagIds.filter((id) => !categoryTagIds.has(id)),
          tagId,
        ];
      });
      setGoodTagGroupsIds(nextGoodTagGroupsIds);
      persistStateRef.current = {
        ...persistStateRef.current,
        goodTagGroupsIds: nextGoodTagGroupsIds,
      };
      await flushPersist();
    },
    [canEdit, flushPersist, goodGroup, goodTagGroupsIds],
  );

  const addBadTagGroup = useCallback(async () => {
    if (!canEdit) return;
    const nextBadTagGroupsIds = [...badTagGroupsIds, []];
    const nextBadExplanationGroups = [...badExplanationGroups, ""];
    setBadTagGroupsIds(nextBadTagGroupsIds);
    setBadExplanationGroups(nextBadExplanationGroups);
    persistStateRef.current = {
      ...persistStateRef.current,
      badTagGroupsIds: nextBadTagGroupsIds,
      badExplanationGroups: nextBadExplanationGroups,
    };
    await flushPersist();
  }, [badExplanationGroups, badTagGroupsIds, canEdit, flushPersist]);

  const addGoodTagGroup = useCallback(async () => {
    if (!canEdit) return;
    const nextGoodTagGroupsIds = [...goodTagGroupsIds, []];
    const nextGoodExplanationGroups = [...goodExplanationGroups, ""];
    setGoodTagGroupsIds(nextGoodTagGroupsIds);
    setGoodExplanationGroups(nextGoodExplanationGroups);
    persistStateRef.current = {
      ...persistStateRef.current,
      goodTagGroupsIds: nextGoodTagGroupsIds,
      goodExplanationGroups: nextGoodExplanationGroups,
    };
    await flushPersist();
  }, [canEdit, flushPersist, goodExplanationGroups, goodTagGroupsIds]);

  const clearBadTagGroup = useCallback(
    async (groupIndex: number) => {
      if (!canEdit) return;
      const nextBadTagGroupsIds =
        badTagGroupsIds.length > 1
          ? badTagGroupsIds.filter((_, index) => index !== groupIndex)
          : badTagGroupsIds.map((groupTagIds, index) =>
              index === groupIndex ? [] : groupTagIds,
            );
      const nextBadExplanationGroups =
        badExplanationGroups.length > 1
          ? badExplanationGroups.filter((_, index) => index !== groupIndex)
          : badExplanationGroups.map((explanation, index) =>
              index === groupIndex ? "" : explanation,
            );
      setBadTagGroupsIds(nextBadTagGroupsIds);
      setBadExplanationGroups(nextBadExplanationGroups);
      persistStateRef.current = {
        ...persistStateRef.current,
        badTagGroupsIds: nextBadTagGroupsIds,
        badExplanationGroups: nextBadExplanationGroups,
      };
      await flushPersist();
    },
    [badExplanationGroups, badTagGroupsIds, canEdit, flushPersist],
  );

  const clearGoodTagGroup = useCallback(
    async (groupIndex: number) => {
      if (!canEdit) return;
      const nextGoodTagGroupsIds =
        goodTagGroupsIds.length > 1
          ? goodTagGroupsIds.filter((_, index) => index !== groupIndex)
          : goodTagGroupsIds.map((groupTagIds, index) =>
              index === groupIndex ? [] : groupTagIds,
            );
      const nextGoodExplanationGroups =
        goodExplanationGroups.length > 1
          ? goodExplanationGroups.filter((_, index) => index !== groupIndex)
          : goodExplanationGroups.map((explanation, index) =>
              index === groupIndex ? "" : explanation,
            );
      setGoodTagGroupsIds(nextGoodTagGroupsIds);
      setGoodExplanationGroups(nextGoodExplanationGroups);
      persistStateRef.current = {
        ...persistStateRef.current,
        goodTagGroupsIds: nextGoodTagGroupsIds,
        goodExplanationGroups: nextGoodExplanationGroups,
      };
      await flushPersist();
    },
    [canEdit, flushPersist, goodExplanationGroups, goodTagGroupsIds],
  );

  const saveBadExplanation = useCallback(
    (groupIndex: number, nextBadExplanation: string) => {
      if (!canEdit) return;
      if (nextBadExplanation === (badExplanationGroups[groupIndex] ?? "")) {
        return;
      }
      const nextBadExplanationGroups = badExplanationGroups.map(
        (explanation, index) =>
          index === groupIndex ? nextBadExplanation : explanation,
      );
      setBadExplanationGroups(nextBadExplanationGroups);
      persistStateRef.current = {
        ...persistStateRef.current,
        badExplanationGroups: nextBadExplanationGroups,
      };
      schedulePersist(EXPLANATION_SAVE_DEBOUNCE_MS);
    },
    [badExplanationGroups, canEdit, schedulePersist],
  );

  const saveGoodExplanation = useCallback(
    (groupIndex: number, nextGoodExplanation: string) => {
      if (!canEdit) return;
      if (nextGoodExplanation === (goodExplanationGroups[groupIndex] ?? "")) {
        return;
      }
      const nextGoodExplanationGroups = goodExplanationGroups.map(
        (explanation, index) =>
          index === groupIndex ? nextGoodExplanation : explanation,
      );
      setGoodExplanationGroups(nextGoodExplanationGroups);
      persistStateRef.current = {
        ...persistStateRef.current,
        goodExplanationGroups: nextGoodExplanationGroups,
      };
      schedulePersist(EXPLANATION_SAVE_DEBOUNCE_MS);
    },
    [canEdit, goodExplanationGroups, schedulePersist],
  );

  return {
    showSaving: saveMutation.isPending || hasPendingExplanationSave,
    dcgScore,
    badTagGroupsIds,
    goodTagGroupsIds,
    selectedBadTags,
    selectedGoodTags,
    badExplanationGroups,
    goodExplanationGroups,
    selectBadTagInCategory,
    selectGoodTagInCategory,
    addBadTagGroup,
    addGoodTagGroup,
    clearBadTagGroup,
    clearGoodTagGroup,
    saveBadExplanation,
    saveGoodExplanation,
  };
}
