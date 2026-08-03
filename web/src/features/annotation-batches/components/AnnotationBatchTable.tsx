import { DataTable } from "@/src/components/table/data-table";
import { DataTableToolbar } from "@/src/components/table/data-table-toolbar";
import TableLink from "@/src/components/table/table-link";
import type { LangfuseColumnDef } from "@/src/components/table/types";
import { LocalIsoDate } from "@/src/components/LocalIsoDate";
import { api } from "@/src/utils/api";
import { NumberParam, useQueryParams, withDefault } from "use-query-params";
import { ExportAnnotationBatchButton } from "@/src/features/annotation-batches/components/ExportAnnotationBatchButton";

type Row = {
  id: string;
  name: string;
  sourceFileName?: string | null;
  questionCount: number;
  rowCount: number;
  completedQuestionCount: number;
  createdAt: Date;
};

export function AnnotationBatchTable({ projectId }: { projectId: string }) {
  const [paginationState, setPaginationState] = useQueryParams({
    pageIndex: withDefault(NumberParam, 0),
    pageSize: withDefault(NumberParam, 50),
  });

  const batches = api.annotationBatches.listBatches.useQuery({
    projectId,
    page: paginationState.pageIndex,
    limit: paginationState.pageSize,
  });

  const columns: LangfuseColumnDef<Row>[] = [
    {
      accessorKey: "name",
      header: "Name",
      id: "name",
      isPinnedLeft: true,
      cell: ({ row }) => {
        const id = row.original.id;
        const name: string = row.getValue("name");
        return (
          <TableLink
            path={`/project/${projectId}/annotation-batches/${id}`}
            value={name}
          />
        );
      },
    },
    {
      accessorKey: "sourceFileName",
      header: "Source File",
      id: "sourceFileName",
      enableHiding: true,
    },
    {
      accessorKey: "questionCount",
      header: "Questions",
      id: "questionCount",
      size: 100,
    },
    {
      accessorKey: "rowCount",
      header: "Rows",
      id: "rowCount",
      size: 100,
    },
    {
      accessorKey: "completedQuestionCount",
      header: "Completed",
      id: "completedQuestionCount",
      size: 110,
      cell: ({ row }) =>
        `${row.original.completedQuestionCount}/${row.original.questionCount}`,
    },
    {
      accessorKey: "createdAt",
      header: "Created At",
      id: "createdAt",
      cell: ({ row }) => <LocalIsoDate date={row.original.createdAt} />,
    },
    {
      accessorKey: "actions",
      header: "Actions",
      id: "actions",
      size: 160,
      cell: ({ row }) => (
        <ExportAnnotationBatchButton projectId={projectId} batchId={row.original.id} />
      ),
    },
  ];

  const data = batches.data?.batches.map((batch) => ({
    id: batch.id,
    name: batch.name,
    sourceFileName: batch.sourceFileName,
    questionCount: batch.questionCount,
    rowCount: batch.rowCount,
    completedQuestionCount: batch.completedQuestionCount,
    createdAt: batch.createdAt,
  }));

  return (
    <>
      <DataTableToolbar columns={columns} />
      <DataTable
        tableName="annotationBatches"
        columns={columns}
        data={
          batches.isLoading
            ? { isLoading: true, isError: false }
            : batches.isError
              ? { isLoading: false, isError: true, error: batches.error.message }
              : { isLoading: false, isError: false, data: data ?? [] }
        }
        pagination={{
          totalCount: batches.data?.totalCount ?? null,
          state: paginationState,
          onChange: setPaginationState,
        }}
      />
    </>
  );
}
