import React from "react";

const readMetadataString = (metadata: unknown, key: string): string => {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return "";
  }
  const value = (metadata as Record<string, unknown>)[key];
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
};

const FieldRow: React.FC<{ label: string; value: string }> = ({
  label,
  value,
}) => (
  <div className="space-y-1">
    <div className="text-muted-foreground text-[11px] font-medium">{label}</div>
    {value.trim() ? (
      <pre className="whitespace-pre-wrap break-words font-mono text-xs">
        {value}
      </pre>
    ) : (
      <span className="text-muted-foreground text-xs italic">—</span>
    )}
  </div>
);

export const LlmJudgePanel: React.FC<{ metadata: unknown }> = ({ metadata }) => {
  const autoLabel = readMetadataString(metadata, "auto_label");
  const autoScore = readMetadataString(metadata, "auto_score");

  return (
    <div className="flex h-full min-h-0 flex-col rounded-md border">
      <div className="border-b px-3 py-1.5 text-sm font-medium">LLM Judge</div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <FieldRow label="auto_label" value={autoLabel} />
        <FieldRow label="auto_score" value={autoScore} />
      </div>
    </div>
  );
};
