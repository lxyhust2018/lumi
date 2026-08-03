import { useEffect, useState } from "react";
import { Card } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Textarea } from "@/src/components/ui/textarea";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";
import { api } from "@/src/utils/api";
import type {
  AnnotationBatchLabelConfig,
  AnnotationBatchSelectedLabel,
} from "@/src/features/annotation-batches/schema";
import { DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG } from "@/src/features/annotation-batches/schema";
import { HierarchicalLabelPicker } from "@/src/features/annotation-batches/components/HierarchicalLabelPicker";

export function AnnotationResultPanel({
  projectId,
  batchId,
  questionRefId,
  rowId,
  schema,
  initialLabels,
  initialComment,
}: {
  projectId: string;
  batchId: string;
  questionRefId: string;
  rowId?: string;
  schema?: AnnotationBatchLabelConfig | null;
  initialLabels?: AnnotationBatchSelectedLabel[];
  initialComment?: string | null;
}) {
  const [labels, setLabels] = useState<AnnotationBatchSelectedLabel[]>(
    initialLabels ?? [],
  );
  const [comment, setComment] = useState(initialComment ?? "");
  const utils = api.useUtils();

  useEffect(() => {
    setLabels(initialLabels ?? []);
    setComment(initialComment ?? "");
  }, [rowId, initialLabels, initialComment]);

  const saveAnnotation = api.annotationBatches.saveAnnotation.useMutation({
    onSuccess: async () => {
      await utils.annotationBatches.invalidate();
      showSuccessToast({
        title: "Annotation saved",
        description: "Your labels and comment have been saved.",
      });
    },
  });

  return (
    <Card className="flex h-full w-80 shrink-0 flex-col gap-4 overflow-y-auto p-3">
      <div>
        <div className="text-sm font-semibold">Annotate</div>
        <div className="text-muted-foreground text-xs">
          Select one or more labels and add optional notes.
        </div>
      </div>
      <HierarchicalLabelPicker
        schema={
          schema && schema.length > 0
            ? schema
            : DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG
        }
        value={labels}
        onChange={setLabels}
      />
      <div className="space-y-1">
        <div className="text-xs font-medium">Comment</div>
        <Textarea value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <Button
        onClick={() =>
          saveAnnotation.mutate({
            projectId,
            batchId,
            questionRefId,
            rowId,
            labels,
            comment: comment || null,
          })
        }
        loading={saveAnnotation.isPending}
      >
        Save annotation
      </Button>
    </Card>
  );
}
