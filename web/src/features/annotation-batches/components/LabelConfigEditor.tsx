import { useEffect, useState } from "react";
import { Button } from "@/src/components/ui/button";
import { Card } from "@/src/components/ui/card";
import { Input } from "@/src/components/ui/input";
import { Textarea } from "@/src/components/ui/textarea";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";
import {
  AnnotationBatchLabelConfigSchema,
  DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG,
} from "@/src/features/annotation-batches/schema";
import { api } from "@/src/utils/api";

const DEFAULT_SCHEMA = JSON.stringify(
  DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG,
  null,
  2,
);

export function LabelConfigEditor({
  projectId,
  config,
}: {
  projectId: string;
  config?: {
    id: string;
    name: string;
    description: string | null;
    schema: unknown;
    isDefault: boolean;
  };
}) {
  const [name, setName] = useState(config?.name ?? "Default labels");
  const [description, setDescription] = useState(config?.description ?? "");
  const [schemaText, setSchemaText] = useState(
    config ? JSON.stringify(config.schema, null, 2) : DEFAULT_SCHEMA,
  );
  const utils = api.useUtils();

  useEffect(() => {
    if (!config) return;
    setName(config.name);
    setDescription(config.description ?? "");
    setSchemaText(JSON.stringify(config.schema, null, 2));
  }, [config]);

  const upsert = api.annotationBatches.upsertLabelConfig.useMutation({
    onSuccess: async () => {
      await utils.annotationBatches.invalidate();
      showSuccessToast({
        title: "Label config saved",
        description: "The label configuration has been updated.",
      });
    },
    onError: (error) => showErrorToast("Failed to save label config", error.message),
  });

  const onSave = () => {
    try {
      const parsed = AnnotationBatchLabelConfigSchema.parse(JSON.parse(schemaText));
      upsert.mutate({
        projectId,
        configId: config?.id,
        name,
        description: description || null,
        schema: parsed,
        isDefault: config?.isDefault ?? true,
      });
    } catch (error) {
      showErrorToast(
        "Invalid label config",
        error instanceof Error ? error.message : "Please check JSON schema.",
      );
    }
  };

  return (
    <Card className="space-y-4 p-3">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <label className="text-sm font-medium">Name</label>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1">
          <label className="text-sm font-medium">Description</label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1">
        <label className="text-sm font-medium">Label schema JSON</label>
        <Textarea
          value={schemaText}
          onChange={(e) => setSchemaText(e.target.value)}
          className="min-h-96 font-mono text-xs"
        />
      </div>
      <Button onClick={onSave} loading={upsert.isPending}>
        Save label config
      </Button>
    </Card>
  );
}
