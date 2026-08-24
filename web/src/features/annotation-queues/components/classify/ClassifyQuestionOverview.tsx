import React, { useMemo } from "react";
import { cn } from "@/src/utils/tailwind";
import { api } from "@/src/utils/api";
import { useV4Beta } from "@/src/features/events/hooks/useV4Beta";
import { useParsedTrace } from "@/src/hooks/useParsedTrace";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/src/components/ui/tabs";
import type {
  ClassifyModelGroupSlice,
  ClassifyPendingItem,
} from "@/src/features/annotation-queues/lib/classifyNavigation";

type ClassifyTurnAnswerCardProps = {
  projectId: string;
  item: ClassifyPendingItem;
  queueItemId: string;
  isActive: boolean;
  isCompleted: boolean;
  onSelect: () => void;
  className?: string;
};

const ClassifyTurnAnswerCard: React.FC<ClassifyTurnAnswerCardProps> = ({
  projectId,
  item,
  queueItemId,
  isActive,
  isCompleted,
  onSelect,
  className,
}) => {
  const { isBetaEnabled } = useV4Beta();
  const itemQuery = api.annotationQueueItems.byId.useQuery(
    {
      projectId,
      itemId: queueItemId,
      isBetaEnabled,
    },
    { enabled: !!queueItemId },
  );

  const traceId = item.traceId ?? itemQuery.data?.objectId ?? null;
  const traceQuery = api.traces.byIdWithObservationsAndScores.useQuery(
    { projectId, traceId: traceId as string },
    { enabled: !!traceId && !isBetaEnabled },
  );

  const trace = traceQuery.data;
  const { parsedOutput } = useParsedTrace({
    traceId: trace?.id ?? traceId ?? "",
    input: trace?.input ?? null,
    output: trace?.output ?? null,
    metadata: trace?.metadata ?? null,
  });

  const outputPreview =
    typeof parsedOutput === "string"
      ? parsedOutput
      : parsedOutput
        ? JSON.stringify(parsedOutput)
        : typeof trace?.output === "string"
          ? trace.output
          : "";

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "rounded-md border p-2 text-left text-xs transition-colors",
        "min-w-[200px] max-w-[280px] shrink-0",
        isActive && "border-primary bg-primary/5 ring-1 ring-primary/30",
        !isActive && "hover:bg-muted/40",
        isCompleted && "opacity-60",
        className,
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-medium">Turn {item.turn || "—"}</span>
        {isCompleted ? (
          <span className="text-muted-foreground">Done</span>
        ) : (
          <span className="text-amber-600 dark:text-amber-400">Pending</span>
        )}
      </div>
      <div className="text-muted-foreground line-clamp-4 whitespace-pre-wrap break-words">
        {traceQuery.isLoading
          ? "Loading…"
          : outputPreview.trim() || "(no output)"}
      </div>
    </button>
  );
};

type ClassifyQuestionOverviewProps = {
  projectId: string;
  modelSlices: ClassifyModelGroupSlice[];
  activeItemId: string | null;
  completedIds: ReadonlySet<string>;
  onSelectItem: (itemId: string) => void;
};

export const ClassifyQuestionOverview: React.FC<ClassifyQuestionOverviewProps> = ({
  projectId,
  modelSlices,
  activeItemId,
  completedIds,
  onSelectItem,
}) => {
  const activeModelKey = useMemo(() => {
    if (!activeItemId) return modelSlices[0]?.modelKey ?? "";
    const slice = modelSlices.find((entry) =>
      entry.allItems.some((item) => item.id === activeItemId),
    );
    return slice?.modelKey ?? modelSlices[0]?.modelKey ?? "";
  }, [modelSlices, activeItemId]);

  const handleTabChange = (modelKey: string) => {
    const slice = modelSlices.find((entry) => entry.modelKey === modelKey);
    if (!slice) return;
    const target =
      slice.pendingItems[0] ?? slice.allItems[0];
    if (target) onSelectItem(target.id);
  };

  if (modelSlices.length === 0) {
    return (
      <div className="text-muted-foreground border-b px-3 py-2 text-sm">
        No answers for this question.
      </div>
    );
  }

  return (
    <div className="border-b px-3 py-2">
      <div className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">
        Model answers (same question)
      </div>
      <Tabs value={activeModelKey} onValueChange={handleTabChange}>
        <TabsList className="h-auto max-w-full flex-wrap justify-start gap-1">
          {modelSlices.map((slice) => (
            <TabsTrigger
              key={slice.modelKey}
              value={slice.modelKey}
              className="gap-1.5"
            >
              <span className="max-w-[160px] truncate">{slice.modelLabel}</span>
              <span className="text-muted-foreground text-xs">
                ({slice.pendingItems.length}/{slice.allItems.length})
              </span>
            </TabsTrigger>
          ))}
        </TabsList>

        {modelSlices.map((slice) => (
          <TabsContent key={slice.modelKey} value={slice.modelKey} className="mt-2">
            {slice.allItems.length === 0 ? (
              <div className="text-muted-foreground text-xs italic">
                No answers for this model.
              </div>
            ) : (
              <div className="flex max-h-[200px] gap-2 overflow-x-auto overflow-y-auto pb-1">
                {slice.allItems.map((item) => (
                  <ClassifyTurnAnswerCard
                    key={item.id}
                    projectId={projectId}
                    item={item}
                    queueItemId={item.id}
                    isActive={activeItemId === item.id}
                    isCompleted={completedIds.has(item.id)}
                    onSelect={() => onSelectItem(item.id)}
                  />
                ))}
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
};
