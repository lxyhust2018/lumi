import React from "react";
import { Textarea } from "@/src/components/ui/textarea";
import type { ClassifyExplanationConfig } from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";

interface LabelExplanationFieldProps {
  config: ClassifyExplanationConfig;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

export const LabelExplanationField: React.FC<LabelExplanationFieldProps> = ({
  config,
  value,
  disabled = false,
  onChange,
}) => {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium">{config.commentLabel}</div>
      <Textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={config.commentPlaceholder}
        disabled={disabled}
        rows={2}
        className="min-h-0 resize-none text-xs"
      />
    </div>
  );
};
