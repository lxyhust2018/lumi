import { useState } from "react";
import { Upload } from "lucide-react";

import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/src/components/ui/dialog";
import { Input } from "@/src/components/ui/input";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";
import { api } from "@/src/utils/api";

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

const getImportFormat = (fileName: string): "csv" | "xlsx" =>
  fileName.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv";

export const ImportTracesButton = ({ projectId }: { projectId: string }) => {
  const [open, setOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const utils = api.useUtils();
  const importMutation = api.traceImports.importTracesFromFile.useMutation({
    onSuccess: async (data) => {
      await utils.traces.invalidate();
      showSuccessToast({
        title: "Trace import finished",
        description: `${data.acceptedCount}/${data.totalRows} rows accepted.`,
      });
      setSelectedFile(null);
      setOpen(false);
    },
    onError: (error) => {
      showErrorToast("Trace import failed", error.message);
    },
  });

  const handleImport = async () => {
    if (!selectedFile) {
      showErrorToast(
        "No file selected",
        "Please select a CSV or XLSX file to import.",
      );
      return;
    }

    const fileBase64 = await fileToBase64(selectedFile);
    await importMutation.mutateAsync({
      projectId,
      fileName: selectedFile.name,
      fileBase64,
      format: getImportFormat(selectedFile.name),
      idStrategy: "deterministic",
      createGeneration: true,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setSelectedFile(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Upload className="mr-2 h-4 w-4" />
          Import traces
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Import traces</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <Input
            id="trace-import-file"
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event) => {
              setSelectedFile(event.target.files?.[0] ?? null);
            }}
          />
          <Button
            type="button"
            className="w-full"
            onClick={() => void handleImport()}
            loading={importMutation.isPending}
            disabled={!selectedFile || importMutation.isPending}
          >
            Import
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
