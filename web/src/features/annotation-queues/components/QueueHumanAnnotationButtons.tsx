import { useState } from "react";
import { Download, Upload } from "lucide-react";

import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/src/components/ui/dialog";
import { Input } from "@/src/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/src/components/ui/select";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";
import {
  DEFAULT_ACTIVE_MODEL,
  MODEL_GROUPS,
  type ModelGroupKey,
} from "@/src/features/annotation-queues/lib/modelGroups";
import { api } from "@/src/utils/api";
import type { RouterOutput } from "@/src/utils/types";

const COMPARISON_TARGET_MODELS = MODEL_GROUPS;

const fileToBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Failed to read file as base64."));
        return;
      }
      resolve(result.split(",")[1] ?? result);
    };
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.readAsDataURL(file);
  });

const downloadBase64File = ({
  base64,
  fileName,
  mimeType,
}: {
  base64: string;
  fileName: string;
  mimeType: string;
}) => {
  const byteCharacters = atob(base64);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const blob = new Blob([new Uint8Array(byteNumbers)], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

type ImportTracesToQueueResult =
  RouterOutput["classifyAnnotation"]["importTracesToQueue"];

type ImportResult = {
  totalRows: number;
  acceptedCount: number;
  failedCount: number;
  queueAssignedCount: number;
  queueSkippedCount: number;
  queueMetadataSkippedCount: number;
};

export const QueueHumanAnnotationButtons = ({
  projectId,
  queueId,
  selectedQuestionKeys,
  disabled,
}: {
  projectId: string;
  queueId: string;
  selectedQuestionKeys: string[];
  disabled?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [targetModel, setTargetModel] =
    useState<ModelGroupKey>(DEFAULT_ACTIVE_MODEL);

  const utils = api.useUtils();

  const exportMutation = api.classifyAnnotation.exportHumanAnnotation.useMutation(
    {
      onError: (error: { message: string }) => {
        showErrorToast("Model comparison export failed", error.message);
      },
    },
  );

  const importMutation = api.classifyAnnotation.importTracesToQueue.useMutation(
    {
      onSuccess: async (data: ImportTracesToQueueResult) => {
        setImportResult({
          totalRows: data.totalRows,
          acceptedCount: data.acceptedCount,
          failedCount: data.failedCount,
          queueAssignedCount: data.queueAssignedCount,
          queueSkippedCount: data.queueSkippedCount,
          queueMetadataSkippedCount: data.queueMetadataSkippedCount ?? 0,
        });
        await Promise.all([
          utils.traces.invalidate(),
          utils.annotationQueueItems.sessionGroupsByQueueId.invalidate({
            projectId,
            queueId,
          }),
          utils.classifyAnnotation.queueItemsWithModel.invalidate({
            projectId,
            queueId,
          }),
        ]);
        const skippedParts: string[] = [];
        if (data.queueSkippedCount > 0) {
          skippedParts.push(`${data.queueSkippedCount} skipped (already in queue)`);
        }
        if ((data.queueMetadataSkippedCount ?? 0) > 0) {
          skippedParts.push(
            `${data.queueMetadataSkippedCount} skipped (metadata 数据缺失)`,
          );
        }
        const skippedSuffix =
          skippedParts.length > 0 ? `, ${skippedParts.join(", ")}.` : ".";

        showSuccessToast({
          title: "Trace import finished",
          description: `${data.acceptedCount}/${data.totalRows} rows imported, ${data.queueAssignedCount} assigned to queue${skippedSuffix}`,
        });
      },
      onError: (error: { message: string }) => {
        showErrorToast("Trace import failed", error.message);
      },
    },
  );

  const handleExport = async () => {
    const questionKeys =
      selectedQuestionKeys.length > 0 ? selectedQuestionKeys : undefined;

    const result = await exportMutation.mutateAsync({
      projectId,
      queueId,
      activeModel: targetModel,
      questionKeys,
    });

    if (result.files.length === 0) {
      showErrorToast(
        "Model comparison export failed",
        questionKeys
          ? "No export files were generated for the selected question(s)."
          : "No export files were generated for this queue.",
      );
      return;
    }

    for (const file of result.files) {
      downloadBase64File(file);
    }

    const scopeLabel =
      questionKeys && questionKeys.length > 0
        ? `${questionKeys.length} selected question(s)`
        : "all questions in queue";

    showSuccessToast({
      title: "Model comparison export ready",
      description: `Downloaded ${result.files.length} file(s) for ${targetModel} vs models present in scope (${scopeLabel}).`,
    });
  };

  const handleImport = async () => {
    if (!selectedFile) {
      showErrorToast(
        "No file selected",
        "Please select a CSV or XLSX file to import.",
      );
      return;
    }

    const lowerName = selectedFile.name.toLowerCase();
    if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".csv")) {
      showErrorToast(
        "Invalid file type",
        "Trace import supports .csv and .xlsx files.",
      );
      return;
    }

    const fileBase64 = await fileToBase64(selectedFile);
    await importMutation.mutateAsync({
      projectId,
      queueId,
      fileName: selectedFile.name,
      fileBase64,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={targetModel}
        onValueChange={(value) => setTargetModel(value as ModelGroupKey)}
        disabled={disabled || exportMutation.isPending}
      >
        <SelectTrigger className="h-8 w-[180px] text-xs">
          <SelectValue placeholder="Target model" />
        </SelectTrigger>
        <SelectContent>
          {COMPARISON_TARGET_MODELS.map((group) => (
            <SelectItem key={group.key} value={group.key}>
              {group.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Button
        variant="outline"
        size="sm"
        disabled={disabled || exportMutation.isPending}
        onClick={() => void handleExport()}
      >
        <Download className="mr-1 h-4 w-4" />
        Download
        {selectedQuestionKeys.length > 0
          ? ` (${selectedQuestionKeys.length})`
          : null}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setSelectedFile(null);
            setImportResult(null);
          }
        }}
      >
        <DialogTrigger asChild>
          <Button variant="outline" size="sm" disabled={disabled}>
            <Upload className="mr-1 h-4 w-4" />
            Upload
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Upload traces to queue</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">
              Uses the same template as trace import (session_id, turn, model,
              prompt1–3, think, content, manual_label, manual_label2,
              manual_score, …). Imported traces appear in Traces and are
              automatically added to this queue.
            </p>
            <p className="text-muted-foreground">
              Required columns: session_id, turn, model, content.
            </p>
            <Input
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setSelectedFile(event.target.files?.[0] ?? null);
                setImportResult(null);
              }}
            />
            <Button
              onClick={() => void handleImport()}
              disabled={!selectedFile || importMutation.isPending}
            >
              {importMutation.isPending ? "Uploading…" : "Upload file"}
            </Button>
            {importResult ? (
              <div className="rounded-md border p-3 text-xs">
                <div>
                  Imported: {importResult.acceptedCount} /{" "}
                  {importResult.totalRows}
                </div>
                <div>Assigned to queue: {importResult.queueAssignedCount}</div>
                {importResult.queueSkippedCount > 0 ? (
                  <div>
                    Skipped (already in queue): {importResult.queueSkippedCount}
                  </div>
                ) : null}
                {importResult.queueMetadataSkippedCount > 0 ? (
                  <div>
                    Skipped (metadata 数据缺失):{" "}
                    {importResult.queueMetadataSkippedCount}
                  </div>
                ) : null}
                <div>Failed: {importResult.failedCount}</div>
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
