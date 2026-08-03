import Page from "@/src/components/layouts/page";
import { Button } from "@/src/components/ui/button";
import { AnnotationBatchTable } from "@/src/features/annotation-batches/components/AnnotationBatchTable";
import { UploadAnnotationBatchDialog } from "@/src/features/annotation-batches/components/UploadAnnotationBatchDialog";
import Link from "next/link";
import { useRouter } from "next/router";

export default function AnnotationBatchesPage() {
  const router = useRouter();
  const projectId = router.query.projectId as string;

  return (
    <Page
      headerProps={{
        title: "Annotation Batches",
        help: {
          description:
            "Upload Excel files to create model comparison annotation tasks.",
          href: "#",
        },
        actionButtonsRight: (
          <div className="flex gap-2">
            <Button variant="secondary" asChild>
              <Link href={`/project/${projectId}/annotation-batches/label-configs`}>
                Label configs
              </Link>
            </Button>
            <UploadAnnotationBatchDialog projectId={projectId} />
          </div>
        ),
      }}
    >
      <div className="flex h-full flex-col p-3">
        <AnnotationBatchTable projectId={projectId} />
      </div>
    </Page>
  );
}
