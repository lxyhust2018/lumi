import { cn } from "@/src/utils/tailwind";

export type ModelTreeItem = {
  id: string;
  modelId: string;
  annotationCount: number;
};

export function ModelTreePanel({
  questionId,
  rows,
  selectedRowId,
  onSelect,
}: {
  questionId: string;
  rows: ModelTreeItem[];
  selectedRowId?: string;
  onSelect: (rowId: string) => void;
}) {
  return (
    <div className="bg-card flex w-56 shrink-0 flex-col overflow-hidden rounded-md border">
      <div className="text-muted-foreground border-b px-3 py-2 text-xs font-semibold uppercase tracking-wide">
        Question {questionId}
      </div>
      <div className="overflow-y-auto py-1">
        {rows.map((row) => (
          <button
            key={row.id}
            type="button"
            className={cn(
              "hover:bg-muted flex w-full items-center justify-between border-l-2 border-transparent px-3 py-2 text-left text-sm",
              selectedRowId === row.id && "bg-muted border-l-primary",
            )}
            onClick={() => onSelect(row.id)}
          >
            <span className="truncate">{row.modelId}</span>
            {row.annotationCount > 0 && (
              <span className="text-muted-foreground text-xs">已标</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
