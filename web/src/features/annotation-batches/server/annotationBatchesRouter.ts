import { throwIfNoProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import {
  createTRPCRouter,
  protectedProjectProcedure,
} from "@/src/server/api/trpc";
import {
  AssignAnnotationBatchQuestionsSchema,
  CompleteAnnotationBatchQuestionSchema,
  CreateAnnotationBatchFromExcelSchema,
  DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG,
  ExportAnnotationBatchSchema,
  GetAnnotationBatchSchema,
  GetAnnotationBatchTaskSchema,
  ListAnnotationBatchesSchema,
  ListAnnotationBatchQuestionsSchema,
  SaveAnnotationBatchAnnotationSchema,
  SetDefaultAnnotationBatchLabelConfigSchema,
  UpsertAnnotationBatchLabelConfigSchema,
} from "@/src/features/annotation-batches/schema";
import { parseAnnotationExcel } from "@/src/features/annotation-batches/server/parseAnnotationExcel";
import {
  buildAnnotationBatchCsv,
  buildAnnotationBatchWorkbook,
} from "@/src/features/annotation-batches/server/exportAnnotationBatch";
import { TRPCError } from "@trpc/server";
import type { Session } from "next-auth";
import { Prisma } from "@langfuse/shared";
import { z } from "zod";

const requireReadAccess = (session: Session | null, projectId: string) =>
  throwIfNoProjectAccess({
    session,
    projectId,
    scope: "annotationQueues:read",
  });

const requireWriteAccess = (session: Session | null, projectId: string) =>
  throwIfNoProjectAccess({
    session,
    projectId,
    scope: "annotationQueues:CUD",
  });

export const annotationBatchesRouter = createTRPCRouter({
  listBatches: protectedProjectProcedure
    .input(ListAnnotationBatchesSchema)
    .query(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      const page = input.page ?? 0;
      const limit = input.limit ?? 50;

      const [batches, totalCount] = await Promise.all([
        ctx.prisma.annotationBatch.findMany({
          where: { projectId: input.projectId },
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: page * limit,
          include: {
            _count: {
              select: {
                questions: true,
                rows: true,
              },
            },
          },
        }),
        ctx.prisma.annotationBatch.count({
          where: { projectId: input.projectId },
        }),
      ]);

      const completedCounts = await ctx.prisma.annotationBatchQuestion.groupBy({
        by: ["batchId"],
        where: {
          projectId: input.projectId,
          batchId: { in: batches.map((batch) => batch.id) },
          status: "COMPLETED",
        },
        _count: true,
      });
      const completedCountByBatch = new Map(
        completedCounts.map((item) => [item.batchId, item._count]),
      );

      return {
        totalCount,
        batches: batches.map((batch) => ({
          ...batch,
          questionCount: batch._count.questions,
          rowCount: batch._count.rows,
          completedQuestionCount: completedCountByBatch.get(batch.id) ?? 0,
        })),
      };
    }),

  createBatchFromExcel: protectedProjectProcedure
    .input(CreateAnnotationBatchFromExcelSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);

      const buffer = Buffer.from(input.fileBase64, "base64");
      let parsed;
      try {
        parsed = await parseAnnotationExcel(buffer);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error("[annotationBatches.createBatchFromExcel] parse error:", error);
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to parse annotation Excel file.",
        });
      }

      try {
        let labelConfigId = input.labelConfigId;
        if (!labelConfigId) {
          const defaultLabelConfig =
            await ctx.prisma.annotationBatchLabelConfig.findFirst({
              where: { projectId: input.projectId, isDefault: true },
              select: { id: true },
            });
          labelConfigId = defaultLabelConfig?.id;
        }

        return await ctx.prisma.$transaction(async (tx) => {
          if (!labelConfigId) {
            const labelConfig = await tx.annotationBatchLabelConfig.create({
              data: {
                projectId: input.projectId,
                name: "Default labels",
                schema: DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG,
                isDefault: true,
              },
              select: { id: true },
            });
            labelConfigId = labelConfig.id;
          }

          const batch = await tx.annotationBatch.create({
            data: {
              projectId: input.projectId,
              name: input.name,
              description: input.description,
              sourceFileName: input.fileName,
              sheetName: parsed.sheetName,
              originalColumns: parsed.originalColumns,
              labelConfigId,
              createdByUserId: ctx.session.user.id,
            },
          });

          await tx.annotationBatchQuestion.createMany({
            data: parsed.questions.map((question) => ({
              projectId: input.projectId,
              batchId: batch.id,
              questionId: question.questionId,
              questionText: question.questionText,
            })),
          });

          const questions = await tx.annotationBatchQuestion.findMany({
            where: {
              projectId: input.projectId,
              batchId: batch.id,
            },
            select: { id: true, questionId: true },
          });
          const questionIdToRef = new Map(
            questions.map((question) => [question.questionId, question.id]),
          );

          await tx.annotationBatchRow.createMany({
            data: parsed.rows.map((row) => ({
              projectId: input.projectId,
              batchId: batch.id,
              questionRefId: questionIdToRef.get(row.questionId)!,
              questionId: row.questionId,
              modelId: row.modelId,
              rowIndex: row.rowIndex,
              rawData: row.rawData as unknown as Prisma.InputJsonValue,
              inputParts: row.inputParts as unknown as Prisma.InputJsonValue,
              output:
                (row.output ?? undefined) as unknown as Prisma.InputJsonValue,
              groundTruth:
                (row.groundTruth ?? undefined) as unknown as Prisma.InputJsonValue,
              metadata:
                (row.metadata ?? undefined) as unknown as Prisma.InputJsonValue,
            })),
          });

          return {
            batch,
            stats: {
              questionCount: parsed.questions.length,
              rowCount: parsed.rows.length,
              originalColumns: parsed.originalColumns,
              warnings: parsed.warnings,
            },
          };
        });
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error("[annotationBatches.createBatchFromExcel] db error:", error);
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Failed to create annotation batch: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        });
      }
    }),

  getBatch: protectedProjectProcedure
    .input(GetAnnotationBatchSchema)
    .query(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      const batch = await ctx.prisma.annotationBatch.findFirst({
        where: { id: input.batchId, projectId: input.projectId },
        include: { labelConfig: true },
      });
      if (!batch) throw new TRPCError({ code: "NOT_FOUND" });
      return batch;
    }),

  listQuestions: protectedProjectProcedure
    .input(ListAnnotationBatchQuestionsSchema)
    .query(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      const page = input.page ?? 0;
      const limit = input.limit ?? 50;
      const [questions, totalCount] = await Promise.all([
        ctx.prisma.annotationBatchQuestion.findMany({
          where: { projectId: input.projectId, batchId: input.batchId },
          orderBy: { questionId: "asc" },
          take: limit,
          skip: page * limit,
          include: {
            _count: {
              select: { rows: true, annotations: true },
            },
          },
        }),
        ctx.prisma.annotationBatchQuestion.count({
          where: { projectId: input.projectId, batchId: input.batchId },
        }),
      ]);
      return { totalCount, questions };
    }),

  assignQuestions: protectedProjectProcedure
    .input(AssignAnnotationBatchQuestionsSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);
      const result = await ctx.prisma.annotationBatchQuestion.updateMany({
        where: {
          projectId: input.projectId,
          batchId: input.batchId,
          id: { in: input.questionIds },
        },
        data: {
          assignedToUserId: input.assignedToUserId,
          status: input.assignedToUserId ? "IN_PROGRESS" : "PENDING",
        },
      });
      return { updatedCount: result.count };
    }),

  getQuestionTask: protectedProjectProcedure
    .input(GetAnnotationBatchTaskSchema)
    .query(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      const question = await ctx.prisma.annotationBatchQuestion.findFirst({
        where: {
          projectId: input.projectId,
          batchId: input.batchId,
          questionId: input.questionId,
        },
        include: {
          rows: {
            orderBy: [{ modelId: "asc" }, { rowIndex: "asc" }],
            include: { annotations: true },
          },
          annotations: true,
          batch: { include: { labelConfig: true } },
        },
      });
      if (!question) throw new TRPCError({ code: "NOT_FOUND" });
      return question;
    }),

  saveAnnotation: protectedProjectProcedure
    .input(SaveAnnotationBatchAnnotationSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);

      await ctx.prisma.annotationBatchQuestion.updateMany({
        where: {
          id: input.questionRefId,
          projectId: input.projectId,
          batchId: input.batchId,
          status: "PENDING",
        },
        data: { status: "IN_PROGRESS" },
      });

      const existing = await ctx.prisma.annotationBatchAnnotation.findFirst({
        where: {
          projectId: input.projectId,
          batchId: input.batchId,
          questionRefId: input.questionRefId,
          rowId: input.rowId ?? null,
          annotatorUserId: ctx.session.user.id,
        },
      });

      if (existing) {
        return ctx.prisma.annotationBatchAnnotation.update({
          where: { id: existing.id },
          data: {
            labels: input.labels,
            comment: input.comment,
          },
        });
      }

      return ctx.prisma.annotationBatchAnnotation.create({
        data: {
          projectId: input.projectId,
          batchId: input.batchId,
          questionRefId: input.questionRefId,
          rowId: input.rowId ?? null,
          annotatorUserId: ctx.session.user.id,
          labels: input.labels,
          comment: input.comment,
        },
      });
    }),

  completeQuestion: protectedProjectProcedure
    .input(CompleteAnnotationBatchQuestionSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);
      return ctx.prisma.annotationBatchQuestion.update({
        where: { id: input.questionRefId, projectId: input.projectId },
        data: {
          status: "COMPLETED",
          completedByUserId: ctx.session.user.id,
          completedAt: new Date(),
        },
      });
    }),

  listLabelConfigs: protectedProjectProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      return ctx.prisma.annotationBatchLabelConfig.findMany({
        where: { projectId: input.projectId },
        orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
      });
    }),

  upsertLabelConfig: protectedProjectProcedure
    .input(UpsertAnnotationBatchLabelConfigSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);
      if (input.isDefault) {
        await ctx.prisma.annotationBatchLabelConfig.updateMany({
          where: { projectId: input.projectId },
          data: { isDefault: false },
        });
      }
      if (input.configId) {
        return ctx.prisma.annotationBatchLabelConfig.update({
          where: { id: input.configId, projectId: input.projectId },
          data: {
            name: input.name,
            description: input.description,
            schema: input.schema,
            isDefault: input.isDefault,
          },
        });
      }
      return ctx.prisma.annotationBatchLabelConfig.create({
        data: {
          projectId: input.projectId,
          name: input.name,
          description: input.description,
          schema: input.schema,
          isDefault: input.isDefault,
        },
      });
    }),

  setDefaultLabelConfig: protectedProjectProcedure
    .input(SetDefaultAnnotationBatchLabelConfigSchema)
    .mutation(async ({ input, ctx }) => {
      requireWriteAccess(ctx.session, input.projectId);
      await ctx.prisma.$transaction([
        ctx.prisma.annotationBatchLabelConfig.updateMany({
          where: { projectId: input.projectId },
          data: { isDefault: false },
        }),
        ctx.prisma.annotationBatchLabelConfig.update({
          where: { id: input.configId, projectId: input.projectId },
          data: { isDefault: true },
        }),
      ]);
      return { success: true };
    }),

  exportBatchResults: protectedProjectProcedure
    .input(ExportAnnotationBatchSchema)
    .mutation(async ({ input, ctx }) => {
      requireReadAccess(ctx.session, input.projectId);
      const batch = await ctx.prisma.annotationBatch.findFirst({
        where: { id: input.batchId, projectId: input.projectId },
        include: {
          rows: {
            orderBy: [{ rowIndex: "asc" }],
            include: { annotations: true },
          },
          questions: true,
        },
      });
      if (!batch) throw new TRPCError({ code: "NOT_FOUND" });

      const questionById = new Map(batch.questions.map((q) => [q.id, q]));
      const rows = batch.rows.map((row) => {
        const annotation = row.annotations[0];
        const question = questionById.get(row.questionRefId);
        return {
          rawData: row.rawData as Record<string, unknown>,
          labels: annotation?.labels as any,
          comment: annotation?.comment,
          annotator: annotation?.annotatorUserId,
          completedAt: question?.completedAt,
          status: question?.status,
        };
      });

      if (input.format === "csv") {
        return {
          fileName: `${batch.name}.csv`,
          mimeType: "text/csv",
          base64: Buffer.from(
            buildAnnotationBatchCsv(batch.originalColumns as string[], rows),
          ).toString("base64"),
        };
      }

      const workbook = await buildAnnotationBatchWorkbook(
        batch.originalColumns as string[],
        rows,
        batch.sheetName ?? "Annotation Results",
      );
      const buffer = await workbook.xlsx.writeBuffer();
      return {
        fileName: `${batch.name}.xlsx`,
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        base64: Buffer.from(buffer).toString("base64"),
      };
    }),
});
