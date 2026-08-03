import Page from "@/src/components/layouts/page";
import { AnnotationQuestionTable } from "@/src/features/annotation-batches/components/AnnotationQuestionTable";
import { ExportAnnotationBatchButton } from "@/src/features/annotation-batches/components/ExportAnnotationBatchButton";
import { api } from "@/src/utils/api";
import { useRouter } from "next/router";

export default function AnnotationBatchDetailPage() {
  const router = useRouter();
  const projectId = router.query.projectId as string;
  const batchId = router.query.batchId as string;

  const batch = api.annotationBatches.getBatch.useQuery(
    { projectId, batchId },
    { enabled: Boolean(projectId && batchId) },
  );

  return (
    <Page
      headerProps={{
        title: batch.data?.name ?? "Annotation Batch",
        breadcrumb: [
          {
            name: "Annotation Batches",
            href: `/project/${projectId}/annotation-batches`,
          },
        ],
        help: {
          description:
            "Review questions imported from Excel, assign annotators, and export annotation results.",
          href: "#",
        },
        actionButtonsRight: batch.data ? (
          <div className="flex gap-2">
            <ExportAnnotationBatchButton
              projectId={projectId}
              batchId={batchId}
              format="xlsx"
            />
            <ExportAnnotationBatchButton
              projectId={projectId}
              batchId={batchId}
              format="csv"
            />
          </div>
        ) : undefined,
      }}
    >
      <div className="flex h-full flex-col p-3">
        <AnnotationQuestionTable projectId={projectId} batchId={batchId} />
      </div>
    </Page>
  );
}
