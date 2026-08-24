import React, { useMemo } from "react";
import { type ScoreDomain } from "@langfuse/shared";
import { PrettyJsonView } from "@/src/components/ui/PrettyJsonView";
import TagList from "@/src/features/tag/components/TagList";
import { CorrectedOutputField } from "@/src/components/trace2/components/IOPreview/components/CorrectedOutputField";
import { getMostRecentCorrection } from "@/src/features/corrections/utils/getMostRecentCorrection";
import { useParsedTrace } from "@/src/hooks/useParsedTrace";
import { GroundTruthPanel } from "./GroundTruthPanel";
import { LlmJudgePanel } from "./LlmJudgePanel";
import { ClassifyHumanAnnotationPanel } from "@/src/features/annotation-queues/components/classify/ClassifyHumanAnnotationPanel";
import {
  CLASSIFY_MIDDLE_METADATA_OMIT_KEYS,
  omitMetadataKeys,
} from "@/src/features/annotation-queues/lib/classifyMetadataDisplay";
import { orderMetadataForDisplay } from "@/src/features/traces-import/lib/metadataColumnOrder";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/src/components/ui/resizable";

/** Classify view hides corrected output UI; keep component mounted for easy re-enable. */
const SHOW_CLASSIFY_CORRECTED_OUTPUT = false;

interface ClassifyTraceProcessorProps {
  trace: {
    id: string;
    projectId: string;
    input: string | null;
    output: string | null;
    metadata: string | null | Record<string, unknown>;
    tags: string[];
    environment: string;
  };
  corrections: ScoreDomain[];
}

export const ClassifyTraceProcessor: React.FC<ClassifyTraceProcessorProps> = ({
  trace,
  corrections,
}) => {
  const { parsedInput, parsedOutput, parsedMetadata } = useParsedTrace({
    traceId: trace.id,
    input: trace.input,
    output: trace.output,
    metadata: trace.metadata,
  });

  const resolvedMetadata = parsedMetadata ?? trace.metadata;

  const metadataForDisplay = useMemo(
    () =>
      omitMetadataKeys(
        orderMetadataForDisplay(resolvedMetadata),
        CLASSIFY_MIDDLE_METADATA_OMIT_KEYS,
      ),
    [resolvedMetadata],
  );

  // Keep PrettyJsonView stable when only omitted tag fields change after save.
  const metadataForDisplayKey = useMemo(
    () => JSON.stringify(metadataForDisplay),
    [metadataForDisplay],
  );
  const stableMetadataForDisplay = useMemo(
    () => metadataForDisplay,
    [metadataForDisplayKey],
  );

  const traceCorrections = (corrections ?? []).filter(
    (c) => c.traceId === trace.id && c.observationId === null,
  );
  const outputCorrection = getMostRecentCorrection(traceCorrections);

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto p-3">
      <div className="mb-3">
        <PrettyJsonView
          key={trace.id + "-input"}
          title="Input"
          json={parsedInput ?? trace.input ?? ""}
          currentView="pretty"
        />
      </div>

      <ResizablePanelGroup
        orientation="horizontal"
        className="mb-3 min-h-[280px]"
      >
        <ResizablePanel defaultSize={50} minSize={25}>
          <div className="h-full pr-2">
            <PrettyJsonView
              key={trace.id + "-output"}
              title="Output"
              json={parsedOutput ?? trace.output ?? ""}
              currentView="pretty"
            />
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={50} minSize={25}>
          <div className="h-full pl-2">
            <GroundTruthPanel metadata={resolvedMetadata} />
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>

      <div className="mb-3">
        <LlmJudgePanel metadata={resolvedMetadata} />
      </div>

      <div className="mb-3">
        <ClassifyHumanAnnotationPanel metadata={resolvedMetadata} />
      </div>

      <div className={SHOW_CLASSIFY_CORRECTED_OUTPUT ? "mb-3" : "hidden"}>
        <CorrectedOutputField
          projectId={trace.projectId}
          traceId={trace.id}
          environment={trace.environment}
          actualOutput={parsedOutput ?? trace.output}
          existingCorrection={outputCorrection}
        />
      </div>

      {trace.tags && trace.tags.length > 0 && (
        <div className="mb-3">
          <div className="mb-1 text-sm font-medium">Tags</div>
          <div className="flex flex-wrap gap-1">
            <TagList selectedTags={trace.tags} isLoading={false} />
          </div>
        </div>
      )}

      <div className="mb-3">
        <PrettyJsonView
          key={trace.id + "-metadata"}
          title="Metadata"
          json={stableMetadataForDisplay}
          currentView="pretty"
        />
      </div>
    </div>
  );
};
