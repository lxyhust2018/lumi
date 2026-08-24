import React, { useEffect, useState } from "react";
import { cn } from "@/src/utils/tailwind";
import type { ClassifyTag } from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";

interface ClassifyTagPillProps {
  tag: ClassifyTag;
  selected: boolean;
  disabled?: boolean;
  tone?: "bad" | "good";
  flashNonce?: number;
  onSelect: () => void;
}

export const ClassifyTagPill: React.FC<ClassifyTagPillProps> = ({
  tag,
  selected,
  disabled = false,
  tone = "bad",
  flashNonce,
  onSelect,
}) => {
  const [flashing, setFlashing] = useState(false);

  useEffect(() => {
    if (flashNonce === undefined) return;
    setFlashing(true);
    const timer = window.setTimeout(() => setFlashing(false), 550);
    return () => window.clearTimeout(timer);
  }, [flashNonce, tag.id]);

  const selectedStyles =
    tone === "good"
      ? "border-dark-green bg-light-green text-dark-green"
      : "border-dark-red bg-light-red text-dark-red";

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "grid w-full cursor-pointer grid-cols-[minmax(4.5rem,auto)_1fr] items-baseline gap-x-2 rounded-md border px-2 py-1.5 text-left transition-colors duration-200",
        "hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50",
        selected ? selectedStyles : "border-border bg-background",
        flashing && "animate-tag-select-flash",
      )}
    >
      <span className="font-mono text-xs">{tag.label}</span>
      {tag.description ? (
        <span
          className={cn(
            "text-[11px] leading-snug",
            selected ? "opacity-90" : "text-muted-foreground",
          )}
        >
          {tag.description}
        </span>
      ) : null}
    </button>
  );
};
