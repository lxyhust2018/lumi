import { auditLog } from "@/src/features/audit-logs/auditLog";
import { throwIfNoProjectAccess } from "@/src/features/rbac/utils/checkProjectAccess";
import { createBatchActionJob } from "@/src/features/table/server/createBatchActionJob";
import {
  createTRPCRouter,
  protectedProjectProcedure,
} from "@/src/server/api/trpc";
import {
  ActionId,
  type AnnotationQueueItem,
  AnnotationQueueObjectType,
  AnnotationQueueStatus,
  BatchActionQuerySchema,
  BatchActionType,
  BatchExportTableName,
  type BatchTableNames,
  LangfuseNotFoundError,
  paginationZod,
  Prisma,
  type TraceDomain,
} from "@langfuse/shared";
import {
  getObservationById,
  getObservationByIdFromEventsTable,
  getTraceIdsForObservations,
  getTracesByIds,
  logger,
} from "@langfuse/shared/src/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getTraceSessionId, getTraceTurn } from "@/src/features/annotation-queues/lib/humanAnnotationColumns";
import {
  filterTraceIdsForQueueAssignment,
  pruneDuplicateQueueTraceItems,
  TraceQueueMetadataError,
} from "@/src/features/annotation-queues/lib/annotationQueueTraceDedup";
import {
  buildClassifyQuestionKey,
  normalizeClassifySessionId,
  normalizeClassifyTurn,
} from "@/src/features/annotation-queues/lib/classifyNavigation";

const isItemLocked = (item: AnnotationQueueItem) => {
  return (
    item.lockedByUserId &&
    item.lockedAt &&
    new Date(item.lockedAt) > new Date(Date.now() - 5 * 60 * 1000)
  );
};

const resolveQueueItemSessionId = ({
  objectId,
  objectType,
  parentTraceId,
  traceById,
}: {
  objectId: string;
  objectType: AnnotationQueueObjectType;
  parentTraceId: string | null;
  traceById: Map<string, TraceDomain>;
}): string => {
  if (objectType === AnnotationQueueObjectType.SESSION) {
    return normalizeClassifySessionId(objectId);
  }

  const traceId =
    objectType === AnnotationQueueObjectType.TRACE
      ? objectId
      : (parentTraceId ?? null);
  if (!traceId) return normalizeClassifySessionId("");

  const trace = traceById.get(traceId);
  if (!trace) return normalizeClassifySessionId("");

  return normalizeClassifySessionId(getTraceSessionId(trace));
};

const MAP_OBJECT_TYPE_TO_ACTION_PROPS: Record<
  AnnotationQueueObjectType,
  {
    actionId: Exclude<
      ActionId,
      ActionId.ObservationAddToDataset | ActionId.ObservationBatchEvaluation
    >;
    tableName: BatchTableNames;
  }
> = {
  [AnnotationQueueObjectType.TRACE]: {
    actionId: ActionId.TraceAddToAnnotationQueue,
    tableName: BatchExportTableName.Traces,
  },
  [AnnotationQueueObjectType.SESSION]: {
    actionId: ActionId.SessionAddToAnnotationQueue,
    tableName: BatchExportTableName.Sessions,
  },
  [AnnotationQueueObjectType.OBSERVATION]: {
    actionId: ActionId.ObservationAddToAnnotationQueue,
    tableName: BatchExportTableName.Observations,
  },
};

export const queueItemRouter = createTRPCRouter({
  typeById: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        itemId: z.string(),
        queueId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const item = await ctx.prisma.annotationQueueItem.findUnique({
        where: {
          id: input.itemId,
          projectId: input.projectId,
          queueId: input.queueId,
        },
        select: {
          objectType: true,
        },
      });
      return item?.objectType;
    }),
  byId: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        itemId: z.string(),
        isBetaEnabled: z.boolean().optional().default(false),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      const item = await ctx.prisma.annotationQueueItem.findUnique({
        where: {
          id: input.itemId,
          projectId: input.projectId,
        },
      });

      // Expected behavior, non-error case: if user has seen item in given session, prior to it being deleted, we return null
      if (!item) return null;
      let lockedByUser: { name: string | null } | null = null;

      if (isItemLocked(item)) {
        lockedByUser = await ctx.prisma.user.findUnique({
          where: {
            id: item.lockedByUserId as string,
          },
          select: {
            name: true,
          },
        });
      }

      const inflatedItem = {
        ...item,
        lockedByUser,
      };

      if (item.objectType === AnnotationQueueObjectType.OBSERVATION) {
        const clickhouseObservation = input.isBetaEnabled
          ? await getObservationByIdFromEventsTable({
              id: item.objectId,
              projectId: input.projectId,
            })
          : await getObservationById({
              id: item.objectId,
              projectId: input.projectId,
            });

        if (!clickhouseObservation) {
          throw new LangfuseNotFoundError("Observation not found");
        }

        return {
          ...inflatedItem,
          parentTraceId: clickhouseObservation?.traceId,
        };
      }

      return inflatedItem;
    }),
  itemsByQueueId: protectedProjectProcedure
    .input(
      z.object({
        queueId: z.string(),
        projectId: z.string(),
        ...paginationZod,
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      const [queueItems, totalItems] = await Promise.all([
        await ctx.prisma.$queryRaw<
          Array<{
            id: string;
            status: AnnotationQueueStatus;
            objectId: string;
            objectType: AnnotationQueueObjectType;
            completedAt: string | null;
            annotatorUserId: string | null;
            annotatorUserImage: string | null;
            annotatorUserName: string | null;
          }>
        >(Prisma.sql`
            SELECT
              aqi.id,
              aqi.status,
              aqi.object_id AS "objectId",
              aqi.object_type AS "objectType",
              aqi.completed_at AS "completedAt",
              aqi.annotator_user_id AS "annotatorUserId",
              u.image AS "annotatorUserImage", 
              u.name AS "annotatorUserName"
            FROM
              annotation_queue_items aqi
            LEFT JOIN 
              users u ON u.id = aqi.annotator_user_id AND u.id in (SELECT user_id FROM organization_memberships WHERE org_id = ${ctx.session.orgId})
            WHERE 
              aqi.project_id = ${input.projectId} AND aqi.queue_id = ${input.queueId}
            ORDER BY 
              aqi.created_at ASC,
              aqi.object_id ASC,
              aqi.object_type ASC
            ${input.limit ? Prisma.sql`LIMIT ${input.limit}` : Prisma.empty}
            ${input.page && input.limit ? Prisma.sql`OFFSET ${input.page * input.limit}` : Prisma.empty}
          `),
        ctx.prisma.annotationQueueItem.count({
          where: {
            queueId: input.queueId,
            projectId: input.projectId,
          },
        }),
      ]);

      const observationIds = queueItems
        .filter(
          (item) => item.objectType === AnnotationQueueObjectType.OBSERVATION,
        )
        .map((item) => item.objectId);

      const traceIds =
        observationIds.length > 0
          ? await getTraceIdsForObservations(input.projectId, observationIds)
          : [];

      return {
        queueItems: queueItems.map((item) => ({
          ...item,
          parentTraceId:
            traceIds.find((t) => t.id === item.objectId)?.traceId || null,
        })),
        totalItems,
      };
    }),
  sessionGroupsByQueueId: protectedProjectProcedure
    .input(
      z.object({
        queueId: z.string(),
        projectId: z.string(),
        ...paginationZod,
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      const queueItems = await ctx.prisma.$queryRaw<
        Array<{
          id: string;
          status: AnnotationQueueStatus;
          objectId: string;
          objectType: AnnotationQueueObjectType;
          completedAt: string | null;
          annotatorUserId: string | null;
          annotatorUserImage: string | null;
          annotatorUserName: string | null;
          createdAt: string;
        }>
      >(Prisma.sql`
            SELECT
              aqi.id,
              aqi.status,
              aqi.object_id AS "objectId",
              aqi.object_type AS "objectType",
              aqi.completed_at AS "completedAt",
              aqi.annotator_user_id AS "annotatorUserId",
              aqi.created_at AS "createdAt",
              u.image AS "annotatorUserImage",
              u.name AS "annotatorUserName"
            FROM
              annotation_queue_items aqi
            LEFT JOIN
              users u ON u.id = aqi.annotator_user_id AND u.id in (SELECT user_id FROM organization_memberships WHERE org_id = ${ctx.session.orgId})
            WHERE
              aqi.project_id = ${input.projectId} AND aqi.queue_id = ${input.queueId}
            ORDER BY
              aqi.created_at ASC,
              aqi.object_id ASC,
              aqi.object_type ASC
          `);

      const observationIds = queueItems
        .filter(
          (item) => item.objectType === AnnotationQueueObjectType.OBSERVATION,
        )
        .map((item) => item.objectId);

      const observationTraceIds =
        observationIds.length > 0
          ? await getTraceIdsForObservations(input.projectId, observationIds)
          : [];

      const traceIds = Array.from(
        new Set(
          queueItems
            .map((item) => {
              if (item.objectType === AnnotationQueueObjectType.TRACE) {
                return item.objectId;
              }
              if (item.objectType === AnnotationQueueObjectType.OBSERVATION) {
                return (
                  observationTraceIds.find((entry) => entry.id === item.objectId)
                    ?.traceId ?? null
                );
              }
              return null;
            })
            .filter((value): value is string => Boolean(value)),
        ),
      );

      const traces =
        traceIds.length > 0
          ? await getTracesByIds(traceIds, input.projectId)
          : [];
      const traceById = new Map(traces.map((trace) => [trace.id, trace]));

      type QuestionGroupAccumulator = {
        questionKey: string;
        sessionId: string;
        turn: string;
        itemIds: string[];
        pendingCount: number;
        totalCount: number;
        firstCreatedAt: Date;
        latestCompletedAt: Date | null;
        annotatorUserId: string | null;
        annotatorUserName: string | null;
        annotatorUserImage: string | null;
      };

      const groupsInOrder: QuestionGroupAccumulator[] = [];
      const groupByQuestionKey = new Map<string, QuestionGroupAccumulator>();

      for (const item of queueItems) {
        const parentTraceId =
          item.objectType === AnnotationQueueObjectType.OBSERVATION
            ? (observationTraceIds.find((entry) => entry.id === item.objectId)
                ?.traceId ?? null)
            : null;
        const sessionId = resolveQueueItemSessionId({
          objectId: item.objectId,
          objectType: item.objectType,
          parentTraceId,
          traceById,
        });
        const traceId =
          item.objectType === AnnotationQueueObjectType.TRACE
            ? item.objectId
            : parentTraceId;
        const trace = traceId ? traceById.get(traceId) : undefined;
        const turn = normalizeClassifyTurn(
          trace ? getTraceTurn(trace) : "",
        );
        const questionKey = buildClassifyQuestionKey(sessionId, turn);

        let group = groupByQuestionKey.get(questionKey);
        if (!group) {
          group = {
            questionKey,
            sessionId,
            turn,
            itemIds: [],
            pendingCount: 0,
            totalCount: 0,
            firstCreatedAt: new Date(item.createdAt),
            latestCompletedAt: null,
            annotatorUserId: null,
            annotatorUserName: null,
            annotatorUserImage: null,
          };
          groupByQuestionKey.set(questionKey, group);
          groupsInOrder.push(group);
        }

        group.itemIds.push(item.id);
        group.totalCount += 1;
        if (item.status === AnnotationQueueStatus.PENDING) {
          group.pendingCount += 1;
        }
        if (item.completedAt) {
          const completedAt = new Date(item.completedAt);
          if (
            !group.latestCompletedAt ||
            completedAt > group.latestCompletedAt
          ) {
            group.latestCompletedAt = completedAt;
            group.annotatorUserId = item.annotatorUserId;
            group.annotatorUserName = item.annotatorUserName;
            group.annotatorUserImage = item.annotatorUserImage;
          }
        }
      }

      const totalItems = groupsInOrder.length;
      const offset = (input.page ?? 0) * (input.limit ?? 50);
      const limit = input.limit ?? 50;
      const sessionGroups = groupsInOrder.slice(offset, offset + limit).map(
        (group) => ({
          questionKey: group.questionKey,
          sessionId: group.sessionId,
          turn: group.turn,
          itemIds: group.itemIds,
          pendingCount: group.pendingCount,
          totalCount: group.totalCount,
          status:
            group.pendingCount > 0
              ? AnnotationQueueStatus.PENDING
              : AnnotationQueueStatus.COMPLETED,
          completedAt: group.latestCompletedAt,
          annotatorUserId: group.annotatorUserId,
          annotatorUserName: group.annotatorUserName,
          annotatorUserImage: group.annotatorUserImage,
        }),
      );

      return {
        sessionGroups,
        totalItems,
      };
    }),
  unseenPendingItemCountByQueueId: protectedProjectProcedure
    .input(
      z.object({
        queueId: z.string(),
        projectId: z.string(),
        seenItemIds: z.array(z.string()),
      }),
    )
    .query(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:read",
      });

      const count = await ctx.prisma.annotationQueueItem.count({
        where: {
          queueId: input.queueId,
          projectId: input.projectId,
          status: AnnotationQueueStatus.PENDING,
          id: {
            notIn: input.seenItemIds,
          },
        },
      });
      return count;
    }),
  createMany: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        queueId: z.string(),
        objectIds: z
          .array(z.string())
          .min(1, "Minimum 1 object_id is required."),
        objectType: z.enum(AnnotationQueueObjectType),
        query: BatchActionQuerySchema.optional(),
        isBatchAction: z.boolean().default(false),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      let createdCount = 0;

      if (input.isBatchAction && input.query) {
        const actionProps =
          MAP_OBJECT_TYPE_TO_ACTION_PROPS[
            input.objectType as "TRACE" | "SESSION"
          ];
        if (!actionProps) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Batch action not supported for object type: ${input.objectType}`,
          });
        }
        const { actionId, tableName } = actionProps;
        await createBatchActionJob({
          projectId: input.projectId,
          actionId,
          actionType: BatchActionType.Create,
          tableName,
          session: ctx.session,
          query: input.query,
          targetId: input.queueId,
        });
      } else {
        let skippedCount = 0;
        let objectIdsToCreate = input.objectIds;

        if (input.objectType === AnnotationQueueObjectType.TRACE) {
          await pruneDuplicateQueueTraceItems({
            prisma: ctx.prisma,
            projectId: input.projectId,
            queueId: input.queueId,
          });

          try {
            const filtered = await filterTraceIdsForQueueAssignment({
              prisma: ctx.prisma,
              projectId: input.projectId,
              queueId: input.queueId,
              traceIds: input.objectIds,
            });
            objectIdsToCreate = filtered.objectIdsToAdd;
            skippedCount = filtered.skippedCount;
          } catch (error) {
            if (error instanceof TraceQueueMetadataError) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: error.message,
              });
            }
            throw error;
          }

          if (objectIdsToCreate.length === 0) {
            const queue = await ctx.prisma.annotationQueue.findUnique({
              where: {
                id: input.queueId,
                projectId: input.projectId,
              },
              select: {
                name: true,
                id: true,
              },
            });

            return {
              createdCount: 0,
              skippedCount,
              queueName: queue?.name,
              queueId: queue?.id,
            };
          }
        }

        const { count } = await ctx.prisma.annotationQueueItem.createMany({
          data: objectIdsToCreate.map((objectId) => ({
            projectId: input.projectId,
            queueId: input.queueId,
            objectId,
            objectType: input.objectType,
          })),
          skipDuplicates: true,
        });
        createdCount = count;

        const createdItems = await ctx.prisma.annotationQueueItem.findMany({
          where: {
            projectId: input.projectId,
            queueId: input.queueId,
            objectId: { in: objectIdsToCreate },
            objectType: input.objectType,
          },
          orderBy: { createdAt: "desc" },
        });

        for (const item of createdItems) {
          await auditLog(
            {
              session: ctx.session,
              resourceType: "annotationQueueItem",
              resourceId: item.id,
              action: "create",
              after: item,
            },
            ctx.prisma,
          );
        }

        const queue = await ctx.prisma.annotationQueue.findUnique({
          where: {
            id: input.queueId,
            projectId: input.projectId,
          },
          select: {
            name: true,
            id: true,
          },
        });

        return {
          createdCount,
          skippedCount,
          queueName: queue?.name,
          queueId: queue?.id,
        };
      }

      const queue = await ctx.prisma.annotationQueue.findUnique({
        where: {
          id: input.queueId,
          projectId: input.projectId,
        },
        select: {
          name: true,
          id: true,
        },
      });

      return {
        createdCount,
        skippedCount: 0,
        queueName: queue?.name,
        queueId: queue?.id,
      };
    }),
  deleteMany: protectedProjectProcedure
    .input(
      z.object({
        itemIds: z.array(z.string()).min(1, "Minimum 1 item_id is required."),
        projectId: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      throwIfNoProjectAccess({
        session: ctx.session,
        projectId: input.projectId,
        scope: "annotationQueues:CUD",
      });

      const items = await ctx.prisma.annotationQueueItem.findMany({
        where: {
          id: {
            in: input.itemIds,
          },
          projectId: input.projectId,
        },
      });

      for (const item of items) {
        await auditLog({
          resourceType: "annotationQueueItem",
          resourceId: item.id,
          before: item,
          action: "delete",
          session: ctx.session,
        });
      }

      const { count } = await ctx.prisma.annotationQueueItem.deleteMany({
        where: {
          id: {
            in: input.itemIds,
          },
          projectId: input.projectId,
        },
      });

      return {
        deletedCount: count,
      };
    }),
  complete: protectedProjectProcedure
    .input(
      z.object({
        projectId: z.string(),
        itemId: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        throwIfNoProjectAccess({
          session: ctx.session,
          projectId: input.projectId,
          scope: "annotationQueues:CUD",
        });

        const item = await ctx.prisma.annotationQueueItem.update({
          where: {
            id: input.itemId,
            projectId: input.projectId,
            status: AnnotationQueueStatus.PENDING,
          },
          data: {
            status: AnnotationQueueStatus.COMPLETED,
            completedAt: new Date(),
            annotatorUserId: ctx.session.user.id,
          },
        });

        await auditLog({
          resourceType: "annotationQueueItem",
          resourceId: item.id,
          action: "complete",
          after: item,
          session: ctx.session,
        });

        return item;
      } catch (error) {
        logger.error(error);
        if (error instanceof TRPCError) {
          throw error;
        }
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "The item to complete was not found, it was likely deleted.",
          });
        }
        throw error;
      }
    }),
});
