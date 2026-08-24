import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowLeft as BackIcon } from "lucide-react";
import { api } from "@/src/utils/api";
import { Button } from "@/src/components/ui/button";
import { Skeleton } from "@/src/components/ui/skeleton";
import { Card } from "@/src/components/ui/card";
import { useHasProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import { useV4Beta } from "@/src/features/events/hooks/useV4Beta";
import {
  AnnotationQueueObjectType,
  AnnotationQueueStatus,
} from "@langfuse/shared";
import { ClassifyAnnotationPanel } from "./ClassifyAnnotationPanel";
import { useAnnotationObjectData } from "../shared/hooks/useAnnotationObjectData";
import {
  buildClassifyQuestionKey,
  buildModelSidebarEntries,
  buildQuestionGroups,
  findFirstItemForQuestion,
  findFirstPendingItem,
  findNextQuestionItemId,
  findPreviousQuestionItemId,
  getCompletedItemIds,
  normalizeClassifySessionId,
  normalizeClassifyTurn,
  formatClassifyTurnForDisplay,
  type ClassifyPendingItem,
} from "@/src/features/annotation-queues/lib/classifyNavigation";
import { computeClassifyDcgScoreFromMetadata } from "@/src/features/annotation-queues/lib/classifyLabelTree";
import {
  ClassifyModelSidebar,
  type ClassifyModelSidebarProps,
} from "./ClassifyModelSidebar";
import { ClassifyTraceProcessor } from "./ClassifyTraceProcessor";
import type { RouterOutput } from "@/src/utils/types";

type QueueItemWithModel =
  RouterOutput["classifyAnnotation"]["queueItemsWithModel"]["items"][number];

interface Props {
  projectId: string;
  annotationQueueId: string;
  initialSessionId?: string;
  initialTurn?: string;
}

export const ClassifyAnnotationPage: React.FC<Props> = ({
  projectId,
  annotationQueueId,
  initialSessionId,
  initialTurn,
}) => {
  const { isBetaEnabled } = useV4Beta();
  const hasAccess = useHasProjectAccess({
    projectId,
    scope: "annotationQueues:CUD",
  });

  const queueItemsQuery = api.classifyAnnotation.queueItemsWithModel.useQuery(
    { projectId, queueId: annotationQueueId },
    { refetchOnWindowFocus: false, refetchOnMount: false },
  );

  const [snapshotItems, setSnapshotItems] = useState<ClassifyPendingItem[] | null>(
    null,
  );
  const [itemIdToTraceId, setItemIdToTraceId] = useState<
    Map<string, string | null>
  >(new Map());
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const [completedIds, setCompletedIds] = useState<Set<string>>(new Set());
  const [currentDcgScore, setCurrentDcgScore] = useState<number | null>(null);

  useEffect(() => {
    if (!queueItemsQuery.data || snapshotItems) return;

    const items: ClassifyPendingItem[] = queueItemsQuery.data.items.map(
      (item: QueueItemWithModel) => ({
        id: item.id,
        objectId: item.objectId,
        objectType: item.objectType,
        traceId: item.traceId,
        model: item.model,
        sessionId: item.sessionId ?? "",
        turn: item.turn ?? "",
        modelGroup: item.modelGroup,
        tagGroupCount: item.tagGroupCount ?? 0,
        status: item.status,
      }),
    );

    const traceMap = new Map<string, string | null>();
    for (const item of items) {
      traceMap.set(item.id, item.traceId);
    }

    const serverCompletedIds = getCompletedItemIds(items);

    setSnapshotItems(items);
    setItemIdToTraceId(traceMap);
    setCompletedIds(serverCompletedIds);

    const first = initialSessionId
      ? findFirstItemForQuestion(
          items,
          serverCompletedIds,
          initialSessionId,
          initialTurn,
        )
      : findFirstPendingItem(items, serverCompletedIds);
    if (first) {
      setCurrentItemId(first.id);
    }
  }, [queueItemsQuery.data, snapshotItems, initialSessionId, initialTurn]);

  const questionGroups = useMemo(
    () => buildQuestionGroups(snapshotItems ?? [], completedIds),
    [snapshotItems, completedIds],
  );

  const currentItem = useMemo(
    () => snapshotItems?.find((item) => item.id === currentItemId) ?? null,
    [snapshotItems, currentItemId],
  );

  const currentQuestionKey = currentItem
    ? buildClassifyQuestionKey(currentItem.sessionId, currentItem.turn)
    : null;

  const currentQuestionItems = useMemo(
    () =>
      questionGroups.find((group) => group.questionKey === currentQuestionKey)
        ?.items ?? [],
    [questionGroups, currentQuestionKey],
  );

  const modelSidebarEntries = useMemo(
    () => buildModelSidebarEntries(currentQuestionItems, completedIds),
    [currentQuestionItems, completedIds],
  );

  const updateTagGroupCount = useCallback((itemId: string, count: number) => {
    setSnapshotItems(
      (prev) => {
        if (!prev) return prev;
        const current = prev.find((item) => item.id === itemId);
        if (!current || current.tagGroupCount === count) return prev;
        return prev.map((item) =>
          item.id === itemId ? { ...item, tagGroupCount: count } : item,
        );
      },
    );
  }, []);

  const handleTagGroupCountChange = useCallback(
    (count: number) => {
      if (!currentItemId) return;
      updateTagGroupCount(currentItemId, count);
    },
    [currentItemId, updateTagGroupCount],
  );

  const handleDcgScoreChange = useCallback((score: number | null) => {
    setCurrentDcgScore(score);
  }, []);

  const selectItem = useCallback((itemId: string) => {
    setCurrentItemId(itemId);
  }, []);

  const handleSelectModel: ClassifyModelSidebarProps["onSelect"] = useCallback(
    (entry) => {
      selectItem(entry.itemId);
    },
    [selectItem],
  );

  const nextItemId = useMemo(
    () =>
      findNextQuestionItemId(snapshotItems ?? [], completedIds, currentItemId),
    [snapshotItems, completedIds, currentItemId],
  );

  const previousItemId = useMemo(
    () => findPreviousQuestionItemId(snapshotItems ?? [], currentItemId),
    [snapshotItems, currentItemId],
  );

  const handleNavigateBack = () => {
    if (!previousItemId) return;
    setCurrentItemId(previousItemId);
  };

  const handleNavigateNext = () => {
    if (!nextItemId) return;
    selectItem(nextItemId);
  };

  const itemQuery = api.annotationQueueItems.byId.useQuery(
    {
      projectId,
      itemId: currentItemId as string,
      isBetaEnabled,
    },
    { enabled: !!currentItemId },
  );

  const parentTraceId = currentItemId
    ? (itemIdToTraceId.get(currentItemId) ?? null)
    : null;

  const relevantItem = useMemo(() => {
    if (!itemQuery.data) return null;
    return { ...itemQuery.data, parentTraceId };
  }, [itemQuery.data, parentTraceId]);

  const objectData = useAnnotationObjectData(relevantItem ?? null, projectId);

  useEffect(() => {
    if (!objectData.data?.metadata) {
      setCurrentDcgScore(null);
      return;
    }
    setCurrentDcgScore(
      computeClassifyDcgScoreFromMetadata(objectData.data.metadata),
    );
  }, [currentItemId, objectData.data?.metadata]);

  const canEditItem =
    hasAccess && relevantItem?.status === AnnotationQueueStatus.PENDING;

  const utils = api.useUtils();
  const completeMutation = api.annotationQueueItems.complete.useMutation({
    onSuccess: () => {
      utils.annotationQueueItems.invalidate();
      if (!currentItemId) return;

      const completedId = currentItemId;
      const nextCompleted = new Set(completedIds);
      nextCompleted.add(completedId);
      setCompletedIds(nextCompleted);
      setSnapshotItems(
        (prev) =>
          prev?.map((item) =>
            item.id === completedId
              ? { ...item, status: AnnotationQueueStatus.COMPLETED }
              : item,
          ) ?? null,
      );
    },
  });

  const handleComplete = async () => {
    if (!relevantItem) return;
    await completeMutation.mutateAsync({
      itemId: relevantItem.id,
      projectId,
    });
  };

  const totalPending = useMemo(
    () =>
      (snapshotItems ?? []).filter((item) => !completedIds.has(item.id)).length,
    [snapshotItems, completedIds],
  );

  const exhausted =
    snapshotItems &&
    snapshotItems.length > 0 &&
    totalPending === 0 &&
    !currentItemId &&
    !initialSessionId;

  const middleContent = () => {
    if (queueItemsQuery.isPending || !snapshotItems) {
      return <Skeleton className="h-full w-full" />;
    }
    if (snapshotItems.length === 0) {
      return (
        <Card className="flex h-full w-full items-center justify-center">
          <span className="text-muted-foreground text-sm">
            No items in this queue.
          </span>
        </Card>
      );
    }
    if (totalPending === 0 && !currentItemId && !initialSessionId) {
      return (
        <Card className="flex h-full w-full items-center justify-center">
          <span className="text-muted-foreground text-sm">
            No remaining items to classify.
          </span>
        </Card>
      );
    }
    if (exhausted || !currentItemId) {
      return (
        <Card className="flex h-full w-full items-center justify-center">
          <span className="text-muted-foreground text-sm">
            No remaining items for this question.
          </span>
        </Card>
      );
    }
    if (
      itemQuery.isPending ||
      (objectData.isLoading && !objectData.data) ||
      !relevantItem
    ) {
      return <Skeleton className="h-full w-full" />;
    }
    if (objectData.isError) {
      return (
        <Card className="flex h-full w-full items-center justify-center">
          <span className="text-muted-foreground text-sm">
            Failed to load trace.
          </span>
        </Card>
      );
    }
    if (
      relevantItem.objectType !== AnnotationQueueObjectType.TRACE &&
      relevantItem.objectType !== AnnotationQueueObjectType.OBSERVATION
    ) {
      return (
        <Card className="flex h-full w-full items-center justify-center">
          <span className="text-muted-foreground text-sm">
            Unsupported object type for classify view.
          </span>
        </Card>
      );
    }
    return (
      <ClassifyTraceProcessor
        trace={objectData.data}
        corrections={objectData.data.corrections ?? []}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <Button variant="ghost" size="sm" asChild>
          <Link
            href={`/project/${projectId}/annotation-queues/${annotationQueueId}`}
          >
            <ArrowLeft className="mr-1 h-4 w-4" />
            Back to queue
          </Link>
        </Button>
        <div className="text-sm font-medium">Classify Annotation</div>
        <div className="w-[120px]" />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[220px_1fr_360px] overflow-hidden">
        <ClassifyModelSidebar
          entries={modelSidebarEntries}
          activeItemId={currentItemId}
          onSelect={handleSelectModel}
        />

        <div className="flex min-h-0 flex-col overflow-hidden">
          {currentQuestionKey ? (
            <div className="flex flex-wrap items-start gap-6 border-b px-4 py-2">
              <div className="min-w-0">
                <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                  Session ID
                </span>
                <div className="mt-0.5 font-mono text-sm">
                  {normalizeClassifySessionId(currentItem?.sessionId)}
                </div>
              </div>
              <div className="shrink-0">
                <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                  Turn
                </span>
                <div className="mt-0.5 font-mono text-sm">
                  {formatClassifyTurnForDisplay(currentItem?.turn)}
                </div>
              </div>
              <div className="shrink-0">
                <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                  DCG_score
                </span>
                <div className="mt-0.5 font-mono text-sm">
                  {currentDcgScore === null ? "—" : currentDcgScore}
                </div>
              </div>
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-hidden">{middleContent()}</div>
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden border-l">
          <div className="min-h-0 flex-1 overflow-hidden">
            {relevantItem && objectData.data ? (
              <ClassifyAnnotationPanel
                projectId={projectId}
                queueId={relevantItem.queueId}
                traceId={
                  relevantItem.parentTraceId ?? relevantItem.objectId
                }
                observationId={
                  relevantItem.parentTraceId
                    ? relevantItem.objectId
                    : undefined
                }
                metadata={objectData.data.metadata}
                canEdit={canEditItem}
                onTagGroupCountChange={handleTagGroupCountChange}
                onDcgScoreChange={handleDcgScoreChange}
              />
            ) : (
              <div className="text-muted-foreground p-4 text-sm">
                Select an answer to annotate.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
            <Button
              onClick={handleNavigateBack}
              variant="outline"
              size="default"
              className="h-9 w-9 shrink-0 px-0"
              disabled={!previousItemId || !hasAccess}
              title="Previous question"
              aria-label="Previous question"
            >
              <BackIcon className="h-4 w-4" />
            </Button>
            <Button
              onClick={handleNavigateNext}
              variant="outline"
              size="default"
              className="h-9 w-9 shrink-0 px-0"
              disabled={!nextItemId || !hasAccess}
              title="Next unanswered question"
              aria-label="Next question"
            >
              <ArrowRight className="h-4 w-4" />
            </Button>
            {relevantItem &&
              (relevantItem.status === AnnotationQueueStatus.PENDING ? (
                <Button
                  onClick={handleComplete}
                  size="default"
                  className="h-9 shrink-0 px-3 text-xs"
                  disabled={
                    completeMutation.isPending ||
                    !hasAccess ||
                    objectData.isError
                  }
                >
                  Mark Completed
                </Button>
              ) : (
                <div className="text-dark-green border-dark-green bg-light-green inline-flex h-9 shrink-0 items-center justify-center rounded-md border px-3 text-xs font-medium">
                  Completed
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
};
