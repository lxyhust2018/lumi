import { z } from "zod";
import {
  createTRPCRouter,
  protectedProjectProcedure,
} from "@/src/server/api/trpc";
import { throwIfNoProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import {
  AnnotationQueueObjectType,
  AnnotationQueueStatus,
} from "@langfuse/shared";
import {
  getTracesByIds,
  getObservationsById,
} from "@langfuse/shared/src/server";
import { TRPCError } from "@trpc/server";
import {
  alignExplanationGroups,
  countHumanTagGroupsFromMetadata,
  getClassifyLabelStorage,
} from "@/src/features/annotation-queues/lib/classifyLabelTree";
import { saveClassifyLabels } from "./classifyAnnotationService";
import {
  addClassifyCustomTag,
  CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET,
  deleteClassifyCustomTag,
  deleteOrphanClassifyCustomTags,
  getClassifyCustomTags,
} from "./classifyAnnotationConfigService";
import {
  exportHumanAnnotationComparison,
  importHumanAnnotationComparison,
  importTracesToAnnotationQueue,
} from "./humanAnnotationService";
import { activeModelSchema } from "../schema";
import {
  getTraceModelRaw,
  getTraceSessionId,
  getTraceTurn,
} from "@/src/features/annotation-queues/lib/humanAnnotationColumns";
import { resolveModelGroup } from "@/src/features/annotation-queues/lib/classifyNavigation";
import type { PrismaClient } from "@langfuse/shared/src/db";

const enrichQueueItemsWithModel = async ({
  prisma,
  projectId,
  queueId,
  status,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
  status?: AnnotationQueueStatus;
}) => {
  const items = await prisma.annotationQueueItem.findMany({
    where: {
      projectId,
      queueId,
      ...(status ? { status } : {}),
    },
    select: {
      id: true,
      objectId: true,
      objectType: true,
      status: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  if (items.length === 0) return { items: [] };

  const observationItems = items.filter(
    (i) => i.objectType === AnnotationQueueObjectType.OBSERVATION,
  );
  const observationIdToTraceId = new Map<string, string>();
  if (observationItems.length > 0) {
    try {
      const obs = await getObservationsById(
        observationItems.map((i) => i.objectId),
        projectId,
      );
      for (const o of obs) {
        if (o.traceId) {
          observationIdToTraceId.set(o.id, o.traceId);
        }
      }
    } catch {
      // ignore — observations without lookup will simply have no metadata
    }
  }

  const traceIds = Array.from(
    new Set(
      items
        .map((i) =>
          i.objectType === AnnotationQueueObjectType.TRACE
            ? i.objectId
            : observationIdToTraceId.get(i.objectId),
        )
        .filter((v): v is string => Boolean(v)),
    ),
  );

  const traces =
    traceIds.length > 0 ? await getTracesByIds(traceIds, projectId) : [];
  const traceById = new Map(traces.map((trace) => [trace.id, trace]));

  return {
    items: items.map((i) => {
      const traceId =
        i.objectType === AnnotationQueueObjectType.TRACE
          ? i.objectId
          : (observationIdToTraceId.get(i.objectId) ?? null);
      const trace = traceId ? traceById.get(traceId) : undefined;
      const modelRaw = trace ? getTraceModelRaw(trace) : "";
      const sessionId = trace ? getTraceSessionId(trace) : "";
      const turn = trace ? getTraceTurn(trace) : "";
      return {
        id: i.id,
        objectId: i.objectId,
        objectType: i.objectType,
        status: i.status,
        traceId,
        model: modelRaw || null,
        sessionId: sessionId || null,
        turn: turn || null,
        modelGroup: resolveModelGroup(modelRaw || null),
        tagGroupCount: trace
          ? countHumanTagGroupsFromMetadata(trace.metadata)
          : 0,
      };
    }),
  };
};

export const classifyAnnotationRouter = createTRPCRouter({
  pendingItemsWithModel: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      const result = await enrichQueueItemsWithModel({
        prisma: ctx.prisma,
        projectId: input.projectId,
        queueId: input.queueId,
        status: AnnotationQueueStatus.PENDING,
      });

      return {
        items: result.items.map(({ status: _status, ...item }) => item),
      };
    }),

  queueItemsWithModel: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      return enrichQueueItemsWithModel({
        prisma: ctx.prisma,
        projectId: input.projectId,
        queueId: input.queueId,
      });
    }),

  saveLabels: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
        traceId: z.string(),
        observationId: z.string().optional(),
        badTagGroups: z.array(z.array(z.string())).optional(),
        goodTagGroups: z.array(z.array(z.string())).optional(),
        badTags: z.array(z.string()).optional(),
        goodTags: z.array(z.string()).optional(),
        badExplanationGroups: z.array(z.string()).optional(),
        goodExplanationGroups: z.array(z.string()).optional(),
        badExplanation: z.string().nullish(),
        goodExplanation: z.string().nullish(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      const queue = await ctx.prisma.annotationQueue.findFirst({
        where: {
          id: input.queueId,
          projectId: input.projectId,
        },
        select: { id: true },
      });

      if (!queue) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Annotation queue not found.",
        });
      }

      const badTagGroups =
        input.badTagGroups ??
        (input.badTags !== undefined ? [input.badTags] : [[]]);
      const goodTagGroups =
        input.goodTagGroups ??
        (input.goodTags !== undefined ? [input.goodTags] : [[]]);
      const badExplanationGroups = alignExplanationGroups(
        input.badExplanationGroups ??
          (input.badExplanation !== undefined
            ? [input.badExplanation ?? ""]
            : [""]),
        badTagGroups.length,
      );
      const goodExplanationGroups = alignExplanationGroups(
        input.goodExplanationGroups ??
          (input.goodExplanation !== undefined
            ? [input.goodExplanation ?? ""]
            : [""]),
        goodTagGroups.length,
      );

      try {
        return await saveClassifyLabels({
          projectId: input.projectId,
          traceId: input.traceId,
          observationId: input.observationId,
          queueId: input.queueId,
          badTagGroups,
          goodTagGroups,
          badExplanationGroups,
          goodExplanationGroups,
          storage: getClassifyLabelStorage(),
          authorUserId: ctx.session.user.id,
        });
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            error instanceof Error
              ? error.message
              : "Failed to save classify labels.",
        });
      }
    }),

  /** Classify-only: team-shared custom tag definitions for the annotate panel. */
  customTags: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      try {
        return await getClassifyCustomTags({
          prisma: ctx.prisma,
          projectId: input.projectId,
        });
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            error instanceof Error
              ? error.message
              : "Failed to load classify custom tags.",
        });
      }
    }),

  addCustomTag: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        groupId: z.string().min(1),
        categoryId: z.string().optional(),
        categoryTitle: z.string().default(""),
        label: z.string().min(1),
        description: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        return await addClassifyCustomTag({
          prisma: ctx.prisma,
          projectId: input.projectId,
          createdByUserId: ctx.session.user.id,
          groupId: input.groupId,
          categoryId: input.categoryId,
          categoryTitle: input.categoryTitle,
          label: input.label,
          description: input.description,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to add classify custom tag.",
        });
      }
    }),

  addBadReasonCodeTag: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        label: z.string().min(1),
        description: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        return await addClassifyCustomTag({
          prisma: ctx.prisma,
          projectId: input.projectId,
          createdByUserId: ctx.session.user.id,
          groupId: CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.groupId,
          categoryId: CLASSIFY_EDITABLE_CUSTOM_TAG_TARGET.categoryId,
          categoryTitle: "原因码",
          label: input.label,
          description: input.description,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to add bad reason code tag.",
        });
      }
    }),

  deleteCustomTag: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        tagId: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        await deleteClassifyCustomTag({
          prisma: ctx.prisma,
          projectId: input.projectId,
          tagId: input.tagId,
        });
        return { success: true as const };
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to delete classify custom tag.",
        });
      }
    }),

  cleanupOrphanCustomTags: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        const removedCount = await deleteOrphanClassifyCustomTags({
          prisma: ctx.prisma,
          projectId: input.projectId,
        });
        return { removedCount };
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to cleanup classify custom tags.",
        });
      }
    }),

  exportHumanAnnotation: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
        activeModel: activeModelSchema,
        questionKeys: z.array(z.string()).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        return await exportHumanAnnotationComparison({
          prisma: ctx.prisma,
          projectId: input.projectId,
          queueId: input.queueId,
          activeModel: input.activeModel,
          questionKeys: input.questionKeys,
        });
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            error instanceof Error
              ? error.message
              : "Failed to export human annotation comparison.",
        });
      }
    }),

  importTracesToQueue: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
        fileBase64: z.string().min(1),
        fileName: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        return await importTracesToAnnotationQueue({
          prisma: ctx.prisma,
          projectId: input.projectId,
          queueId: input.queueId,
          fileBase64: input.fileBase64,
          fileName: input.fileName,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to import traces to annotation queue.",
        });
      }
    }),

  importHumanAnnotation: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
        fileBase64: z.string().min(1),
        fileName: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      try {
        return await importHumanAnnotationComparison({
          prisma: ctx.prisma,
          projectId: input.projectId,
          queueId: input.queueId,
          fileBase64: input.fileBase64,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "Failed to import human annotation comparison.",
        });
      }
    }),
});
