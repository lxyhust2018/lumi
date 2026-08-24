import React from "react";
import { cn } from "@/src/utils/tailwind";
import type { ClassifyModelSidebarEntry } from "@/src/features/annotation-queues/lib/classifyNavigation";

export interface ClassifyModelSidebarProps {
  entries: ClassifyModelSidebarEntry[];
  activeItemId: string | null;
  onSelect: (entry: ClassifyModelSidebarEntry) => void;
}

export function ClassifyModelSidebar({
  entries,
  activeItemId,
  onSelect,
}: ClassifyModelSidebarProps) {
  return (
    <div className="flex h-full flex-col overflow-hidden border-r">
      <div className="text-muted-foreground px-3 py-2 text-xs font-semibold tracking-wide uppercase">
        Models
      </div>
      <div className="flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <div className="text-muted-foreground px-3 py-2 text-xs">
            No models for this question.
          </div>
        ) : null}
        {entries.map((entry) => {
          const active =
            activeItemId !== null && entry.itemIds.includes(activeItemId);
          return (
            <button
              key={entry.modelKey}
              type="button"
              onClick={() => onSelect(entry)}
              className={cn(
                "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60",
                active && "bg-muted font-medium",
              )}
            >
              <span className="min-w-0 truncate" title={entry.label}>
                {entry.label}
              </span>
              <span className="text-muted-foreground flex items-center gap-1 text-xs">
                <span>{entry.tagGroupCount}</span>
                {entry.completed ? (
                  <span aria-label="Completed" title="Completed">
                    ✅
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
