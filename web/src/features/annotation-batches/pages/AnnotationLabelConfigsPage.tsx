import Page from "@/src/components/layouts/page";
import { LabelConfigEditor } from "@/src/features/annotation-batches/components/LabelConfigEditor";
import { api } from "@/src/utils/api";
import { useRouter } from "next/router";

export default function AnnotationLabelConfigsPage() {
  const router = useRouter();
  const projectId = router.query.projectId as string;
  const configs = api.annotationBatches.listLabelConfigs.useQuery(
    { projectId },
    { enabled: Boolean(projectId) },
  );
  const selectedConfig = configs.data?.find((config) => config.isDefault) ?? configs.data?.[0];

  return (
    <Page
      headerProps={{
        title: "Annotation Batch Label Configs",
        breadcrumb: [
          {
            name: "Annotation Batches",
            href: `/project/${projectId}/annotation-batches`,
          },
        ],
        help: {
          description:
            "Configure project-level hierarchical labels used by annotation batches.",
          href: "#",
        },
      }}
      scrollable
    >
      <div className="flex flex-col gap-3 p-3">
        {configs.isLoading ? (
          <div className="p-3">Loading...</div>
        ) : (
          <LabelConfigEditor projectId={projectId} config={selectedConfig} />
        )}
      </div>
    </Page>
  );
}
