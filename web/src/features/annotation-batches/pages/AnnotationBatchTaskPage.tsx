import { useMemo, useState } from "react";
import Page from "@/src/components/layouts/page";
import { Button } from "@/src/components/ui/button";
import { AnnotationResultPanel } from "@/src/features/annotation-batches/components/AnnotationResultPanel";
import { ModelTreePanel } from "@/src/features/annotation-batches/components/ModelTreePanel";
import { UploadedTraceViewer } from "@/src/features/annotation-batches/components/UploadedTraceViewer";
import type { AnnotationBatchLabelConfig, AnnotationBatchSelectedLabel } from "@/src/features/annotation-batches/schema";
import { api } from "@/src/utils/api";
import { useRouter } from "next/router";

export default function AnnotationBatchTaskPage() {
  const router = useRouter();
  const projectId = router.query.projectId as string;
  const batchId = router.query.batchId as string;
  const questionId = decodeURIComponent(router.query.questionId as string);
  const [selectedRowId, setSelectedRowId] = useState<string | undefined>();
  const utils = api.useUtils();

  const task = api.annotationBatches.getQuestionTask.useQuery(
    { projectId, batchId, questionId },
    { enabled: Boolean(projectId && batchId && questionId) },
  );

  const completeQuestion = api.annotationBatches.completeQuestion.useMutation({
    onSuccess: async () => {
      await utils.annotationBatches.invalidate();
      router.push(`/project/${projectId}/annotation-batches/${batchId}`);
    },
  });

  const rows = task.data?.rows ?? [];
  const selectedRow = useMemo(() => {
    if (rows.length === 0) return undefined;
    return rows.find((row) => row.id === selectedRowId) ?? rows[0];
  }, [rows, selectedRowId]);

  const selectedAnnotation = selectedRow?.annotations[0];
  const labelSchema = task.data?.batch.labelConfig?.schema as
    | AnnotationBatchLabelConfig
    | undefined;

  return (
    <Page
      headerProps={{
        title: `Question ${questionId}`,
        breadcrumb: [
          {
            name: "Annotation Batches",
            href: `/project/${projectId}/annotation-batches`,
          },
          {
            name: task.data?.batch.name ?? "Batch",
            href: `/project/${projectId}/annotation-batches/${batchId}`,
          },
        ],
        actionButtonsRight: task.data ? (
          <Button
            onClick={() =>
              completeQuestion.mutate({
                projectId,
                batchId,
                questionRefId: task.data.id,
              })
            }
            loading={completeQuestion.isPending}
          >
            Complete question
          </Button>
        ) : undefined,
      }}
    >
      <div className="flex h-full gap-3 overflow-hidden p-3">
        {task.isLoading || !task.data || !selectedRow ? (
          <div className="p-3">Loading...</div>
        ) : (
          <>
            <ModelTreePanel
              questionId={questionId}
              rows={rows.map((row) => ({
                id: row.id,
                modelId: row.modelId,
                annotationCount: row.annotations.length,
              }))}
              selectedRowId={selectedRow.id}
              onSelect={setSelectedRowId}
            />
            <UploadedTraceViewer
              row={{
                modelId: selectedRow.modelId,
                rawData: selectedRow.rawData as Record<string, unknown>,
                inputParts: selectedRow.inputParts as {
                  key: string;
                  value: unknown;
                }[],
                output: selectedRow.output,
                groundTruth: selectedRow.groundTruth,
                metadata: selectedRow.metadata as Record<string, unknown> | null,
              }}
            />
            <AnnotationResultPanel
              projectId={projectId}
              batchId={batchId}
              questionRefId={task.data.id}
              rowId={selectedRow.id}
              schema={labelSchema}
              initialLabels={
                selectedAnnotation?.labels as AnnotationBatchSelectedLabel[] | undefined
              }
              initialComment={selectedAnnotation?.comment}
            />
          </>
        )}
      </div>
    </Page>
  );
}
