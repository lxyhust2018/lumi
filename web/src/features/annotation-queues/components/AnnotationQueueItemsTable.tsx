import { DataTable } from "@/src/components/table/data-table";
import TableLink from "@/src/components/table/table-link";
import { type LangfuseColumnDef } from "@/src/components/table/types";
import { api } from "@/src/utils/api";
import { safeExtract } from "@/src/utils/map-utils";
import { useQueryParams, withDefault, NumberParam } from "use-query-params";
import { DataTableToolbar } from "@/src/components/table/data-table-toolbar";
import useColumnVisibility from "@/src/features/column-visibility/hooks/useColumnVisibility";
import { type AnnotationQueueStatus } from "@langfuse/shared";
import { useRowHeightLocalStorage } from "@/src/components/table/data-table-row-height-switch";
import { ChevronDown, Trash } from "lucide-react";
import useColumnOrder from "@/src/features/column-visibility/hooks/useColumnOrder";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/src/components/ui/avatar";
import { type RouterOutput } from "@/src/utils/types";
import { type RowSelectionState } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/src/components/ui/dropdown-menu";
import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/dialog";
import { Checkbox } from "@/src/components/ui/checkbox";
import { useHasProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import { StatusBadge } from "@/src/components/layouts/status-badge";
import { QueueHumanAnnotationButtons } from "@/src/features/annotation-queues/components/QueueHumanAnnotationButtons";
import { formatClassifyTurnForDisplay } from "@/src/features/annotation-queues/lib/classifyNavigation";

const QueueItemTableMultiSelectAction = ({
  selectedItemIds,
  projectId,
  onDeleteSuccess,
}: {
  selectedItemIds: string[];
  projectId: string;
  onDeleteSuccess: () => void;
}) => {
  const utils = api.useUtils();
  const [open, setOpen] = useState(false);

  const hasDeleteAccess = useHasProjectAccess({
    projectId,
    scope: "annotationQueues:CUD",
  });
  const mutDeleteItems = api.annotationQueueItems.deleteMany.useMutation({
    onSuccess: () => {
      onDeleteSuccess();
      void utils.annotationQueueItems.itemsByQueueId.invalidate();
      void utils.annotationQueueItems.sessionGroupsByQueueId.invalidate();
    },
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button disabled={selectedItemIds.length < 1}>
            Actions ({selectedItemIds.length} selected)
            <ChevronDown className="h-5 w-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            disabled={!hasDeleteAccess}
            onClick={() => {
              setOpen(true);
            }}
          >
            <Trash className="mr-2 h-4 w-4" />
            <span>Delete</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={open}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setOpen(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete queue items</DialogTitle>
            <DialogDescription>
              This action cannot be undone and removes the selected annotation
              queue item(s), but
              <strong> does not delete associated scores.</strong>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="sm:justify-start">
            <Button
              type="button"
              variant="destructive"
              loading={mutDeleteItems.isPending}
              disabled={mutDeleteItems.isPending}
              onClick={() => {
                void mutDeleteItems
                  .mutateAsync({
                    itemIds: selectedItemIds,
                    projectId,
                  })
                  .then(() => {
                    setOpen(false);
                  });
              }}
            >
              Delete {selectedItemIds.length} item(s)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export type QueueSessionGroupRowData = {
  id: string;
  questionKey: string;
  sessionId: string;
  turn: string;
  itemIds: string[];
  pendingCount: number;
  totalCount: number;
  status: AnnotationQueueStatus;
  completedAt: string;
  annotatorUser: {
    userId?: string;
    userName?: string;
    image?: string;
  };
};

export function AnnotationQueueItemsTable({
  projectId,
  queueId,
}: {
  projectId: string;
  queueId: string;
}) {
  const [paginationState, setPaginationState] = useQueryParams({
    pageIndex: withDefault(NumberParam, 0),
    pageSize: withDefault(NumberParam, 50),
  });
  const [selectedRows, setSelectedRows] = useState<RowSelectionState>({});

  const [rowHeight, setRowHeight] = useRowHeightLocalStorage("queueItems", "s");
  const sessionGroups = api.annotationQueueItems.sessionGroupsByQueueId.useQuery(
    {
      projectId,
      queueId,
      page: paginationState.pageIndex,
      limit: paginationState.pageSize,
    },
  );

  const tableRows = useMemo(
    () =>
      safeExtract(sessionGroups.data, "sessionGroups", []).map((group) =>
        convertToTableRow(group),
      ),
    [sessionGroups.data],
  );

  const sessionIdToItemIds = useMemo(
    () =>
      new Map(tableRows.map((row) => [row.questionKey, row.itemIds] as const)),
    [tableRows],
  );

  const selectedQuestionKeys = useMemo(
    () =>
      Object.entries(selectedRows)
        .filter(([, selected]) => selected)
        .map(([questionKey]) => questionKey),
    [selectedRows],
  );

  const selectedItemIds = useMemo(
    () =>
      selectedQuestionKeys.flatMap(
        (questionKey) => sessionIdToItemIds.get(questionKey) ?? [],
      ),
    [selectedQuestionKeys, sessionIdToItemIds],
  );

  const hasWriteAccess = useHasProjectAccess({
    projectId,
    scope: "annotationQueues:CUD",
  });

  const columns: LangfuseColumnDef<QueueSessionGroupRowData>[] = [
    {
      id: "select",
      accessorKey: "select",
      size: 30,
      isPinnedLeft: true,
      isFixedPosition: true,
      header: ({ table }) => {
        return (
          <div className="flex h-full items-center">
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
                if (!value) {
                  setSelectedRows({});
                }
              }}
              aria-label="Select all"
              className="opacity-60"
            />
          </div>
        );
      },
      cell: ({ row }) => {
        return (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label="Select row"
            className="mt-1 opacity-60 data-[state=checked]:mt-[5px]"
          />
        );
      },
    },
    {
      accessorKey: "sessionId",
      header: "session_id",
      id: "sessionId",
      size: 120,
      isFixedPosition: true,
      cell: ({ row }) => {
        const { sessionId, turn } = row.original;
        const params = new URLSearchParams({
          sessionId,
          turn,
        });
        return (
          <TableLink
            path={`/project/${projectId}/annotation-queues/${queueId}/classify-annotation?${params.toString()}`}
            value={sessionId}
          />
        );
      },
    },
    {
      accessorKey: "turn",
      header: "turn",
      id: "turn",
      size: 60,
      cell: ({ row }) => (
        <span className="font-mono text-sm">
          {formatClassifyTurnForDisplay(row.original.turn)}
        </span>
      ),
    },
    {
      accessorKey: "totalCount",
      header: "Answers",
      id: "totalCount",
      size: 70,
      cell: ({ row }) => {
        const { pendingCount, totalCount } = row.original;
        return (
          <span className="text-muted-foreground text-sm">
            {pendingCount} pending / {totalCount}
          </span>
        );
      },
    },
    {
      accessorKey: "status",
      header: "Status",
      id: "status",
      size: 60,
      cell: ({ row }) => {
        const status: QueueSessionGroupRowData["status"] =
          row.getValue("status");
        return (
          <StatusBadge
            className="capitalize"
            type={status.toLowerCase()}
            isLive={false}
          />
        );
      },
    },
    {
      accessorKey: "completedAt",
      header: "Completed At",
      id: "completedAt",
      defaultHidden: true,
      enableHiding: true,
      size: 60,
    },
    {
      accessorKey: "annotatorUser",
      header: "Completed by",
      id: "annotatorUser",
      enableHiding: true,
      size: 80,
      cell: ({ row }) => {
        const annotatorUser: QueueSessionGroupRowData["annotatorUser"] =
          row.getValue("annotatorUser");
        if (!annotatorUser || !annotatorUser.userId) return null;

        const { userId, userName, image } = annotatorUser;
        return (
          <div className="flex items-center space-x-2">
            <Avatar className="h-7 w-7">
              <AvatarImage
                src={image ?? undefined}
                alt={userName ?? "User Avatar"}
              />
              <AvatarFallback>
                {userName
                  ? userName
                      .split(" ")
                      .map((word) => word[0])
                      .slice(0, 2)
                      .concat("")
                  : null}
              </AvatarFallback>
            </Avatar>
            <span>{userName ?? userId}</span>
          </div>
        );
      },
    },
  ];

  const [columnVisibility, setColumnVisibility] =
    useColumnVisibility<QueueSessionGroupRowData>(
      `queueItemsColumnVisibility-${projectId}`,
      columns,
    );

  const [columnOrder, setColumnOrder] = useColumnOrder<QueueSessionGroupRowData>(
    "queueItemsColumnOrder",
    columns,
  );

  return (
    <>
      <DataTableToolbar
        columns={columns}
        columnVisibility={columnVisibility}
        setColumnVisibility={setColumnVisibility}
        columnOrder={columnOrder}
        setColumnOrder={setColumnOrder}
        rowHeight={rowHeight}
        setRowHeight={setRowHeight}
        actionButtons={[
          <QueueHumanAnnotationButtons
            key="queue-human-annotation"
            projectId={projectId}
            queueId={queueId}
            selectedQuestionKeys={selectedQuestionKeys}
            disabled={!hasWriteAccess}
          />,
          selectedItemIds.length > 0 ? (
            <QueueItemTableMultiSelectAction
              selectedItemIds={selectedItemIds}
              projectId={projectId}
              onDeleteSuccess={() => {
                setSelectedRows({});
              }}
            />
          ) : null,
        ]}
      />
      <DataTable
        tableName={"annotationQueueItems"}
        columns={columns}
        data={
          sessionGroups.isLoading
            ? { isLoading: true, isError: false }
            : sessionGroups.isError
              ? {
                  isLoading: false,
                  isError: true,
                  error: sessionGroups.error.message,
                }
              : {
                  isLoading: false,
                  isError: false,
                  data: tableRows,
                }
        }
        help={{
          description:
            "Questions are grouped by session_id and turn. Open Classify to annotate all model answers for a question.",
          href: "#",
        }}
        pagination={{
          totalCount: sessionGroups.data?.totalItems ?? null,
          onChange: setPaginationState,
          state: paginationState,
        }}
        rowSelection={selectedRows}
        setRowSelection={setSelectedRows}
        columnVisibility={columnVisibility}
        onColumnVisibilityChange={setColumnVisibility}
        columnOrder={columnOrder}
        onColumnOrderChange={setColumnOrder}
        rowHeight={rowHeight}
      />
    </>
  );
}

const convertToTableRow = (
  group: RouterOutput["annotationQueueItems"]["sessionGroupsByQueueId"]["sessionGroups"][number],
): QueueSessionGroupRowData => ({
  id: group.questionKey,
  questionKey: group.questionKey,
  sessionId: group.sessionId,
  turn: group.turn,
  itemIds: group.itemIds,
  pendingCount: group.pendingCount,
  totalCount: group.totalCount,
  status: group.status,
  completedAt: group.completedAt
    ? new Date(group.completedAt).toLocaleString()
    : "",
  annotatorUser: {
    userId: group.annotatorUserId ?? undefined,
    userName: group.annotatorUserName ?? undefined,
    image: group.annotatorUserImage ?? undefined,
  },
});
