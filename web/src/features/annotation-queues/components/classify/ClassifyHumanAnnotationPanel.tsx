import React, { useMemo } from "react";
import {
  getClassifyLabelTreeConfig,
  readValidBadAnnotationGroupsFromMetadata,
  readValidGoodAnnotationGroupsFromMetadata,
  type ValidClassifyAnnotationGroup,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";

const ValidGroupBlock: React.FC<{
  label: string;
  groups: ValidClassifyAnnotationGroup[];
}> = ({ label, groups }) => {
  if (groups.length === 0) {
    return (
      <div className="space-y-1">
        <div className="text-muted-foreground text-[11px] font-medium">
          {label}
        </div>
        <span className="text-muted-foreground text-xs italic">—</span>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div className="text-muted-foreground text-[11px] font-medium">{label}</div>
      <div className="space-y-2">
        {groups.map((group, index) => (
          <div key={`${label}-${index}-${group.tags.join(",")}`}>
            {groups.length > 1 ? (
              <div className="text-muted-foreground mb-0.5 text-[10px]">
                组 {index + 1}
              </div>
            ) : null}
            <div className="mb-1 font-mono text-xs">{group.tags.join(", ")}</div>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs">
              {group.explanation}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
};

export const ClassifyHumanAnnotationPanel: React.FC<{ metadata: unknown }> = ({
  metadata,
}) => {
  const { badExplanation, goodExplanation, storage } = useMemo(() => {
    const config = getClassifyLabelTreeConfig();
    return {
      badExplanation: config.badExplanation,
      goodExplanation: config.goodExplanation,
      storage: config.storage,
    };
  }, []);

  const badGroups = useMemo(
    () => readValidBadAnnotationGroupsFromMetadata(metadata, storage),
    [metadata, storage],
  );
  const goodGroups = useMemo(
    () => readValidGoodAnnotationGroupsFromMetadata(metadata, storage),
    [metadata, storage],
  );

  const hasContent = badGroups.length > 0 || goodGroups.length > 0;

  if (!hasContent) {
    return null;
  }

  return (
    <div className="flex h-full min-h-0 flex-col rounded-md border">
      <div className="border-b px-3 py-1.5 text-sm font-medium">人评说明</div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <ValidGroupBlock
          label={badExplanation.commentLabel}
          groups={badGroups}
        />
        <ValidGroupBlock
          label={goodExplanation.commentLabel}
          groups={goodGroups}
        />
      </div>
    </div>
  );
};
