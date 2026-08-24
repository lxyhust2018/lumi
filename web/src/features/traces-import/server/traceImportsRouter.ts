import ExcelJS from "exceljs";
import type { Session } from "next-auth";

import { throwIfNoProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import { createTRPCRouter, protectedProjectProcedure } from "@/src/server/api/trpc";
import { tracesTableCols } from "@langfuse/shared";
import {
  clickhouseSearchCondition,
  createFilterFromFilterState,
  FilterList,
  queryClickhouse,
  tracesTableUiColumnDefinitions,
} from "@langfuse/shared/src/server";
import { TRPCError } from "@trpc/server";

import {
  ExportLumiTracesCsvSchema,
  ImportTracesFromFileSchema,
} from "../schema";
import {
  importTracesFromFileService,
} from "./importTracesFromFileService";

const requireTraceImportAccess = (session: Session | null, projectId: string) =>
  throwIfNoProjectAccess({
    session,
    projectId,
    // There is no dedicated traces:create scope in the current RBAC model.
    // Reuse annotationQueues:CUD because trace import is used by the human-eval workflow.
    scope: "annotationQueues:CUD",
  });

const LUMI_TRACE_EXPORT_COLUMNS = [
  "session_id",
  "turn",
  "model",
  "prompt1",
  "prompt2",
  "prompt3",
  "GT",
  "Rubric",
  "think",
  "content",
  "manual_label",
  "manual_label2",
  "manual_score",
  "auto_label",
  "auto_score",
] as const;

const getMetadataValue = (
  metadata: unknown,
  key: (typeof LUMI_TRACE_EXPORT_COLUMNS)[number],
) => {
  if (!metadata || typeof metadata !== "object") return "";
  const record = metadata as Record<string, unknown>;
  if (key === "session_id") {
    const sessionValue = record.session_id ?? record.session;
    if (sessionValue === undefined || sessionValue === null) return "";
    if (typeof sessionValue === "string") return sessionValue;
    return JSON.stringify(sessionValue);
  }
  const value = record[key];
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
};

const buildLumiTracesXlsx = async (rows: { metadata: unknown }[]) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Lumi Traces");

  sheet.columns = LUMI_TRACE_EXPORT_COLUMNS.map((col) => ({
    header: col,
    key: col,
    width: 20,
  }));

  for (const row of rows) {
    sheet.addRow(
      Object.fromEntries(
        LUMI_TRACE_EXPORT_COLUMNS.map((col) => [
          col,
          getMetadataValue(row.metadata, col),
        ]),
      ),
    );
  }

  return workbook.xlsx.writeBuffer();
};

export const traceImportsRouter = createTRPCRouter({
  importTracesFromFile: protectedProjectProcedure
    .input(ImportTracesFromFileSchema)
    .mutation(async ({ input, ctx }) => {
      requireTraceImportAccess(ctx.session, input.projectId);

      try {
        const result = await importTracesFromFileService(input);
        const { importedTraceIds: _importedTraceIds, ...response } = result;
        return response;
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to import traces from file.",
        });
      }
    }),

  exportLumiTracesCsv: protectedProjectProcedure
    .input(ExportLumiTracesCsvSchema)
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "batchExports:create",
      });

      const traceOnlyFilters = (input.filter ?? []).filter((filter) => {
        const columnDef = tracesTableUiColumnDefinitions.find(
          (column) =>
            column.uiTableName === filter.column ||
            column.uiTableId === filter.column,
        );
        return columnDef?.clickhouseTableName !== "observations";
      });

      const filterList = new FilterList([]);
      filterList.push(
        ...createFilterFromFilterState(
          traceOnlyFilters,
          tracesTableUiColumnDefinitions,
          tracesTableCols,
        ),
      );
      const appliedFilter = filterList.apply();
      const search = clickhouseSearchCondition(
        input.searchQuery ?? undefined,
        input.searchType,
        "t",
      );

      const rowLimit = input.limit ?? 10000;
      const rows = await queryClickhouse<{ metadata: Record<string, string> }>({
        query: `
          SELECT
            t.metadata as metadata
          FROM traces t
          WHERE t.project_id = {projectId: String}
            ${appliedFilter.query ? `AND ${appliedFilter.query}` : ""}
            ${search.query}
          LIMIT 1 BY id, project_id
          LIMIT {rowLimit: Int32}
        `,
        params: {
          projectId: input.projectId,
          rowLimit,
          ...appliedFilter.params,
          ...search.params,
        },
        tags: {
          feature: "tracing",
          type: "lumi-trace-export",
          projectId: input.projectId,
        },
      });

      const buffer = await buildLumiTracesXlsx(rows);
      return {
        fileName: `lumi-traces-${new Date().toISOString()}.xlsx`,
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        base64: Buffer.from(buffer).toString("base64"),
        rowCount: rows.length,
      };
    }),
});
