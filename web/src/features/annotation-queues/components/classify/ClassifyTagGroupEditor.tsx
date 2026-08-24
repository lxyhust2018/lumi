import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/src/components/ui/collapsible";
import { cn } from "@/src/utils/tailwind";
import type {
  ClassifyTag,
  ClassifyTagCategory,
  ClassifyTagGroup,
} from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";
import { ClassifyTagPill } from "./ClassifyTagPill";

interface ClassifyTagGroupEditorProps {
  group: ClassifyTagGroup;
  selectedTagIds: string[];
  onSelectTag: (categoryId: string, tagId: string) => void;
  onClear: () => void;
  disabled?: boolean;
  tone?: "bad" | "good";
}

const getSelectedTagInCategory = (
  category: ClassifyTagCategory,
  selectedTagIds: string[],
): ClassifyTag | null =>
  category.tags.find((tag) => selectedTagIds.includes(tag.id)) ?? null;

export const ClassifyTagGroupEditor: React.FC<ClassifyTagGroupEditorProps> = ({
  group,
  selectedTagIds,
  onSelectTag,
  onClear,
  disabled = false,
  tone = "bad",
}) => {
  const [groupOpen, setGroupOpen] = useState(true);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(
    null,
  );
  const [flashNonce, setFlashNonce] = useState(0);
  const [lastFlashedTagId, setLastFlashedTagId] = useState<string | null>(null);

  const summaryLabels = useMemo(
    () =>
      group.categories
        .map(
          (category) =>
            getSelectedTagInCategory(category, selectedTagIds)?.label,
        )
        .filter((label): label is string => Boolean(label)),
    [group.categories, selectedTagIds],
  );

  const activeCategoryIndex = useMemo(() => {
    for (let index = 0; index < group.categories.length; index++) {
      const category = group.categories[index];
      const hasSelection = category.tags.some((tag) =>
        selectedTagIds.includes(tag.id),
      );
      if (!hasSelection) return index;
    }
    return group.categories.length;
  }, [group.categories, selectedTagIds]);

  const isAllComplete = activeCategoryIndex === group.categories.length;

  const wasAllCompleteRef = useRef(isAllComplete);

  useEffect(() => {
    if (selectedTagIds.length === 0) {
      setEditingCategoryId(null);
      setGroupOpen(true);
    }
  }, [selectedTagIds.length]);

  useEffect(() => {
    if (isAllComplete && !wasAllCompleteRef.current) {
      setGroupOpen(false);
      setEditingCategoryId(null);
    }
    wasAllCompleteRef.current = isAllComplete;
  }, [isAllComplete]);

  const handleSelectTag = (categoryId: string, tagId: string) => {
    if (disabled) return;
    setLastFlashedTagId(tagId);
    setFlashNonce((nonce) => nonce + 1);
    setEditingCategoryId(null);
    onSelectTag(categoryId, tagId);
  };

  const activeCategory =
    editingCategoryId !== null
      ? (group.categories.find((category) => category.id === editingCategoryId) ??
        null)
      : !isAllComplete
        ? (group.categories[activeCategoryIndex] ?? null)
        : null;

  const headerText =
    summaryLabels.length > 0
      ? `${group.title}：${summaryLabels.join(",")}`
      : group.title;

  return (
    <Collapsible open={groupOpen} onOpenChange={setGroupOpen}>
      <div className="rounded-md border">
        <div className="flex items-center gap-1 px-2 py-1.5">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
            >
              <span className="truncate font-mono text-xs">{headerText}</span>
              <ChevronDown
                className={cn(
                  "text-muted-foreground h-3 w-3 shrink-0 transition-transform",
                  groupOpen && "rotate-180",
                )}
              />
            </button>
          </CollapsibleTrigger>
          {!disabled && summaryLabels.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 px-2 text-[11px]"
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation();
                onClear();
              }}
            >
              清除
            </Button>
          ) : null}
        </div>

        <CollapsibleContent className="space-y-2 border-t px-2 pb-2 pt-1.5">
          {isAllComplete && editingCategoryId === null ? (
            <div className="space-y-1">
              <div className="text-muted-foreground text-[11px]">
                点击修改某一项
              </div>
              {group.categories.map((category) => {
                const selectedTag = getSelectedTagInCategory(
                  category,
                  selectedTagIds,
                );
                return (
                  <button
                    key={category.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setEditingCategoryId(category.id)}
                    className="hover:bg-muted/40 flex w-full items-center gap-2 rounded-md px-1 py-1 text-left disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="text-muted-foreground shrink-0 text-[11px]">
                      {category.title}
                    </span>
                    <span className="font-mono text-xs">{selectedTag?.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {activeCategory ? (
            <div className="space-y-1">
              <div className="space-y-1">
                {activeCategory.tags.map((tag) => (
                  <ClassifyTagPill
                    key={tag.id}
                    tag={tag}
                    tone={tone}
                    disabled={disabled}
                    selected={selectedTagIds.includes(tag.id)}
                    flashNonce={
                      lastFlashedTagId === tag.id ? flashNonce : undefined
                    }
                    onSelect={() =>
                      handleSelectTag(activeCategory.id, tag.id)
                    }
                  />
                ))}
              </div>
            </div>
          ) : null}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
};
