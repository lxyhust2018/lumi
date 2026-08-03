import { useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Textarea } from "@/src/components/ui/textarea";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";
import { api } from "@/src/utils/api";

const fileToBase64 = async (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

export function UploadAnnotationBatchDialog({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [labelConfigId, setLabelConfigId] = useState<string | undefined>();
  const utils = api.useUtils();

  const labelConfigs = api.annotationBatches.listLabelConfigs.useQuery(
    { projectId },
    { enabled: open && Boolean(projectId) },
  );

  const createBatch = api.annotationBatches.createBatchFromExcel.useMutation({
    onSuccess: async (result) => {
      await utils.annotationBatches.invalidate();
      setOpen(false);
      setName("");
      setDescription("");
      setFile(null);
      setLabelConfigId(undefined);
      showSuccessToast({
        title: "Annotation batch uploaded",
        description: `Imported ${result.stats.questionCount} questions and ${result.stats.rowCount} rows.`,
      });
    },
    onError: (error) => showErrorToast("Upload failed", error.message),
  });

  const onUpload = async () => {
    if (!file) return;
    const fileBase64 = await fileToBase64(file);
    createBatch.mutate({
      projectId,
      name: name || file.name.replace(/\.[^.]+$/, ""),
      description: description || undefined,
      fileName: file.name,
      fileBase64,
      labelConfigId,
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Upload className="mr-1 h-4 w-4" />
          Upload Excel
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Upload annotation batch</DialogTitle>
          <DialogDescription>
            Upload an Excel file with question_id/model_id and prompt columns.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="space-y-1">
            <label className="text-sm font-medium">Batch name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium">Description</label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium">Excel file</label>
            <Input
              type="file"
              accept=".xlsx,.xls"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium">Label config</label>
            <Select
              value={labelConfigId ?? "__default__"}
              onValueChange={(value) =>
                setLabelConfigId(value === "__default__" ? undefined : value)
              }
            >
              <SelectTrigger>
                <SelectValue placeholder="Use project default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__default__">Use project default</SelectItem>
                {labelConfigs.data?.map((config) => (
                  <SelectItem key={config.id} value={config.id}>
                    {config.name}
                    {config.isDefault ? " (default)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button
            onClick={onUpload}
            disabled={!file || createBatch.isPending}
            loading={createBatch.isPending}
          >
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
