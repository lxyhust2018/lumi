import { Download } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { api } from "@/src/utils/api";

export function ExportAnnotationBatchButton({
  projectId,
  batchId,
  format = "xlsx",
}: {
  projectId: string;
  batchId: string;
  format?: "xlsx" | "csv";
}) {
  const exportBatch = api.annotationBatches.exportBatchResults.useMutation({
    onSuccess: (file) => {
      const link = document.createElement("a");
      link.href = `data:${file.mimeType};base64,${file.base64}`;
      link.download = file.fileName;
      link.click();
    },
    onError: (error) => showErrorToast("Export failed", error.message),
  });

  return (
    <Button
      variant="secondary"
      onClick={() => exportBatch.mutate({ projectId, batchId, format })}
      loading={exportBatch.isPending}
    >
      <Download className="mr-1 h-4 w-4" />
      Export {format.toUpperCase()}
    </Button>
  );
}
