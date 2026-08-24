import React, { useMemo } from "react";
import { Card } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Check, Loader2, Plus } from "lucide-react";
import { getClassifyLabelTreeConfig } from "@/src/features/annotation-queues/lib/classifyLabelTree";
import { useClassifyLabels } from "./hooks/useClassifyLabels";
import { useCustomClassifyTags } from "./hooks/useCustomClassifyTags";
import { LabelExplanationField } from "./LabelExplanationField";
import { ClassifyTagGroupEditor } from "./ClassifyTagGroupEditor";
import { ClassifyTagEditorDialog } from "./ClassifyTagEditorDialog";

interface ClassifyAnnotationPanelProps {
  projectId: string;
  queueId: string;
  traceId: string;
  observationId?: string;
  metadata: unknown;
  canEdit: boolean;
  onTagGroupCountChange?: (count: number) => void;
  onDcgScoreChange?: (score: number | null) => void;
}

export const ClassifyAnnotationPanel: React.FC<ClassifyAnnotationPanelProps> = ({
  projectId,
  queueId,
  traceId,
  observationId,
  metadata,
  canEdit,
  onTagGroupCountChange,
  onDcgScoreChange,
}) => {
  const labelConfig = useMemo(() => getClassifyLabelTreeConfig(), []);
  const {
    badGroup,
    goodGroup,
    customTags,
    addBadReasonCode,
    deleteCustomTag,
    isAdding,
    isDeleting,
  } = useCustomClassifyTags(projectId, {
    canEdit,
  });

  const {
    showSaving,
    badTagGroupsIds,
    goodTagGroupsIds,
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
  } = useClassifyLabels({
    projectId,
    queueId,
    traceId,
    observationId,
    metadata,
    canEdit,
    badGroup,
    goodGroup,
    onTagGroupCountChange,
    onDcgScoreChange,
  });

  return (
    <Card className="flex h-full flex-col overflow-y-auto p-2 text-sm">
      <div className="bg-background sticky top-0 z-10 flex items-center justify-between pb-2">
        <span className="text-sm font-medium">Annotate</span>
        <div className="flex items-center gap-2">
          <ClassifyTagEditorDialog
            customTags={customTags}
            disabled={!canEdit}
            onAddBadReasonCode={addBadReasonCode}
            onDeleteTag={deleteCustomTag}
            isAdding={isAdding}
            isDeleting={isDeleting}
          />
          <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
            {showSaving ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Check className="h-3 w-3" />
            )}
            <span>{showSaving ? "Saving" : "Saved"}</span>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        {badGroup ? (
          <div className="space-y-2">
            {badTagGroupsIds.map((selectedTagIds, groupIndex) => (
              <div
                key={`${traceId}-bad-group-${groupIndex}`}
                className="space-y-2"
              >
                <ClassifyTagGroupEditor
                  group={badGroup}
                  selectedTagIds={selectedTagIds}
                  onSelectTag={(categoryId, tagId) =>
                    selectBadTagInCategory(groupIndex, categoryId, tagId)
                  }
                  onClear={() => clearBadTagGroup(groupIndex)}
                  disabled={!canEdit}
                  tone="bad"
                />
                <LabelExplanationField
                  config={labelConfig.badExplanation}
                  value={badExplanationGroups[groupIndex] ?? ""}
                  disabled={!canEdit}
                  onChange={(value) => saveBadExplanation(groupIndex, value)}
                />
              </div>
            ))}
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={!canEdit}
                onClick={() => void addBadTagGroup()}
              >
                <Plus className="mr-1 h-3 w-3" />
                添加标签组
              </Button>
            </div>
          </div>
        ) : null}

        {goodGroup ? (
          <div className="space-y-2">
            {goodTagGroupsIds.map((selectedTagIds, groupIndex) => (
              <div
                key={`${traceId}-good-group-${groupIndex}`}
                className="space-y-2"
              >
                <ClassifyTagGroupEditor
                  group={goodGroup}
                  selectedTagIds={selectedTagIds}
                  onSelectTag={(categoryId, tagId) =>
                    selectGoodTagInCategory(groupIndex, categoryId, tagId)
                  }
                  onClear={() => clearGoodTagGroup(groupIndex)}
                  disabled={!canEdit}
                  tone="good"
                />
                <LabelExplanationField
                  config={labelConfig.goodExplanation}
                  value={goodExplanationGroups[groupIndex] ?? ""}
                  disabled={!canEdit}
                  onChange={(value) => saveGoodExplanation(groupIndex, value)}
                />
              </div>
            ))}
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={!canEdit}
                onClick={() => void addGoodTagGroup()}
              >
                <Plus className="mr-1 h-3 w-3" />
                添加标签组
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
};
