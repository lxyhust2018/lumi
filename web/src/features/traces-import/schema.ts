import { z } from "zod";
import {
  orderBy,
  singleFilter,
  TracingSearchType,
} from "@langfuse/shared";

export const TraceImportFormat = z.enum(["csv", "xlsx"]);

export const ImportTracesFromFileSchema = z.object({
  projectId: z.string(),
  fileName: z.string().min(1),
  fileBase64: z.string().min(1),
  format: TraceImportFormat.default("csv"),
  idStrategy: z.enum(["uuid", "deterministic"]).default("deterministic"),
  createGeneration: z.boolean().default(true),
});

export type ImportTracesFromFileInput = z.infer<
  typeof ImportTracesFromFileSchema
>;

export const ExportLumiTracesCsvSchema = z.object({
  projectId: z.string(),
  searchQuery: z.string().nullable().optional(),
  searchType: z.array(TracingSearchType).optional(),
  filter: z.array(singleFilter).nullable(),
  orderBy,
  limit: z.number().int().min(1).max(10000).default(10000),
  page: z.number().int().min(0).default(0),
});

export type ExportLumiTracesCsvInput = z.infer<
  typeof ExportLumiTracesCsvSchema
>;

export type TraceImportError = {
  rowIndex: number;
  message: string;
};

export type TraceImportWarning = {
  rowIndex?: number;
  message: string;
};

export type TraceImportResult = {
  totalRows: number;
  acceptedCount: number;
  failedCount: number;
  errors: TraceImportError[];
  warnings: TraceImportWarning[];
};
