import React from "react";

export const GroundTruthPanel: React.FC<{ metadata: unknown }> = ({
  metadata,
}) => {
  const raw =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).GT
      : undefined;

  let body: React.ReactNode;
  if (raw === null || raw === undefined) {
    body = <span className="text-muted-foreground text-xs italic">—</span>;
  } else if (typeof raw === "string") {
    body = <pre className="whitespace-pre-wrap break-words text-xs">{raw}</pre>;
  } else if (typeof raw === "number" || typeof raw === "boolean") {
    body = <pre className="text-xs">{String(raw)}</pre>;
  } else {
    body = (
      <pre className="overflow-x-auto text-xs">
        {JSON.stringify(raw, null, 2)}
      </pre>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col rounded-md border">
      <div className="border-b px-3 py-1.5 text-sm font-medium">
        Ground Truth
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{body}</div>
    </div>
  );
};
