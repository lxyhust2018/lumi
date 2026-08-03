import { Card } from "@/src/components/ui/card";
import { IOTableCell } from "@/src/components/ui/IOTableCell";

const stringifyValue = (value: unknown) => {
  if (value == null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
};

function KeyValueTable({ rows }: { rows: { key: string; value: unknown }[] }) {
  return (
    <div className="overflow-hidden rounded-md border">
      {rows.map((row) => (
        <div key={row.key} className="grid grid-cols-[160px_1fr] border-b last:border-b-0">
          <div className="bg-muted/40 text-muted-foreground px-3 py-2 text-xs font-medium">
            {row.key}
          </div>
          <div className="min-w-0 px-3 py-2 text-xs">
            <IOTableCell data={stringifyValue(row.value)} singleLine={false} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function UploadedTraceViewer({
  row,
}: {
  row: {
    modelId: string;
    rawData: Record<string, unknown>;
    inputParts: { key: string; value: unknown }[];
    output?: unknown;
    groundTruth?: unknown;
    metadata?: Record<string, unknown> | null;
  };
}) {
  const metadataRows = Object.entries(row.metadata ?? {}).map(([key, value]) => ({
    key,
    value,
  }));

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
      <Card className="p-3">
        <div className="mb-2 text-sm font-semibold">Model: {row.modelId}</div>
        <div className="text-muted-foreground text-xs">
          Uploaded trace snapshot from Excel row data.
        </div>
      </Card>

      <Card className="space-y-3 p-3">
        <div className="text-sm font-semibold">Input</div>
        <KeyValueTable rows={row.inputParts} />
      </Card>

      {row.output !== undefined && row.output !== null && (
        <Card className="space-y-3 p-3">
          <div className="text-sm font-semibold">Output</div>
          <IOTableCell data={stringifyValue(row.output)} singleLine={false} />
        </Card>
      )}

      {row.groundTruth !== undefined && row.groundTruth !== null && (
        <Card className="space-y-3 p-3">
          <div className="text-sm font-semibold">Ground Truth</div>
          <IOTableCell data={stringifyValue(row.groundTruth)} singleLine={false} />
        </Card>
      )}

      {metadataRows.length > 0 && (
        <Card className="space-y-3 p-3">
          <div className="text-sm font-semibold">Metadata</div>
          <KeyValueTable rows={metadataRows} />
        </Card>
      )}
    </div>
  );
}
