import { DataTable } from "@/src/components/table/data-table";
import { DataTableToolbar } from "@/src/components/table/data-table-toolbar";
import TableLink from "@/src/components/table/table-link";
import type { LangfuseColumnDef } from "@/src/components/table/types";
import { Button } from "@/src/components/ui/button";
import { Checkbox } from "@/src/components/ui/checkbox";
import { MultiSelectCombobox } from "@/src/components/ui/multi-select-combobox";
import { useUserSearch } from "@/src/hooks/useUserSearch";
import { X } from "lucide-react";
import { api } from "@/src/utils/api";
import { NumberParam, useQueryParams, withDefault } from "use-query-params";
import { useState } from "react";
import type { RowSelectionState } from "@tanstack/react-table";

type Assignee = { id: string; name: string | null; email: string | null };

type Row = {
  id: string;
  questionId: string;
  status: string;
  assignedToUserId?: string | null;
  rowCount: number;
  annotationCount: number;
};

export function AnnotationQuestionTable({
  projectId,
  batchId,
}: {
  projectId: string;
  batchId: string;
}) {
  const [paginationState, setPaginationState] = useQueryParams({
    pageIndex: withDefault(NumberParam, 0),
    pageSize: withDefault(NumberParam, 50),
  });
  const [selectedRows, setSelectedRows] =
    useState<RowSelectionState>({});
  const [assignee, setAssignee] = useState<Assignee | null>(null);
  const utils = api.useUtils();

  const questions = api.annotationBatches.listQuestions.useQuery({
    projectId,
    batchId,
    page: paginationState.pageIndex,
    limit: paginationState.pageSize,
  });
  const assignQuestions = api.annotationBatches.assignQuestions.useMutation({
    onSuccess: () => {
      utils.annotationBatches.invalidate();
      setSelectedRows({});
    },
  });

  const userSearch = useUserSearch({ projectId });

  const selectedIds = Object.entries(selectedRows)
    .filter(([, selected]) => selected)
    .map(([id]) => id);

  const columns: LangfuseColumnDef<Row>[] = [
    {
      accessorKey: "select",
      id: "select",
      size: 30,
      isPinnedLeft: true,
      isFixedPosition: true,
      header: ({ table }) => (
        <Checkbox
          checked={
            table.getIsAllPageRowsSelected()
              ? true
              : table.getIsSomePageRowsSelected()
                ? "indeterminate"
                : false
          }
          onCheckedChange={(value) => {
            table.toggleAllPageRowsSelected(!!value);
            if (!value) setSelectedRows({});
          }}
          aria-label="Select all"
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label="Select row"
        />
      ),
    },
    {
      accessorKey: "questionId",
      header: "Question ID",
      id: "questionId",
      isPinnedLeft: true,
      cell: ({ row }) => (
        <TableLink
          path={`/project/${projectId}/annotation-batches/${batchId}/tasks/${encodeURIComponent(row.original.questionId)}`}
          value={row.original.questionId}
        />
      ),
    },
    { accessorKey: "status", header: "Status", id: "status" },
    {
      accessorKey: "assignedToUserId",
      header: "Assignee",
      id: "assignedToUserId",
      cell: ({ row }) => row.original.assignedToUserId ?? "—",
    },
    { accessorKey: "rowCount", header: "Models", id: "rowCount" },
    {
      accessorKey: "annotationCount",
      header: "Annotations",
      id: "annotationCount",
    },
  ];

  const rows = questions.data?.questions.map((question) => ({
    id: question.id,
    questionId: question.questionId,
    status: question.status,
    assignedToUserId: question.assignedToUserId,
    rowCount: question._count.rows,
    annotationCount: question._count.annotations,
  }));

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2 px-2">
        <div className="w-72">
          <MultiSelectCombobox
            selectedItems={assignee ? [assignee] : []}
            onItemsChange={(items) => setAssignee(items[0] ?? null)}
            searchQuery={userSearch.searchQuery}
            onSearchChange={userSearch.setSearchQuery}
            searchResults={userSearch.searchResults}
            isLoading={userSearch.isLoading}
            placeholder="Search member to assign..."
            hasMoreResults={userSearch.hasMoreResults}
            getItemKey={(user) => user.id}
            renderItem={(user, isSelected, onToggle) => (
              <div
                className="hover:bg-muted/50 flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors"
                onClick={onToggle}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">
                    {user.name || "Unnamed User"}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    {user.email}
                  </p>
                </div>
                {isSelected && (
                  <div className="text-muted-foreground text-xs">✓</div>
                )}
              </div>
            )}
            renderSelectedItem={(user, onRemove) => (
              <div className="bg-muted flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs">
                <span className="max-w-32 truncate">
                  {user.name || user.email}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="hover:bg-muted-foreground/20 h-4 w-4 p-0"
                  onClick={onRemove}
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
            )}
          />
        </div>
        <Button
          variant="secondary"
          disabled={selectedIds.length === 0 || assignQuestions.isPending}
          loading={assignQuestions.isPending}
          onClick={() =>
            assignQuestions.mutate({
              projectId,
              batchId,
              questionIds: selectedIds,
              assignedToUserId: assignee?.id ?? null,
            })
          }
        >
          Assign {selectedIds.length > 0 ? `${selectedIds.length} ` : ""}selected
        </Button>
      </div>
      <DataTableToolbar columns={columns} />
      <DataTable
        tableName="annotationBatchQuestions"
        columns={columns}
        rowSelection={selectedRows}
        setRowSelection={setSelectedRows}
        data={
          questions.isLoading
            ? { isLoading: true, isError: false }
            : questions.isError
              ? {
                  isLoading: false,
                  isError: true,
                  error: questions.error.message,
                }
              : { isLoading: false, isError: false, data: rows ?? [] }
        }
        pagination={{
          totalCount: questions.data?.totalCount ?? null,
          state: paginationState,
          onChange: setPaginationState,
        }}
      />
    </>
  );
}
