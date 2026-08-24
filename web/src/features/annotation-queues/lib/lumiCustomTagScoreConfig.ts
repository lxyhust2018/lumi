import {
  filterAndValidateDbScoreConfigList,
  ScoreConfigDataType,
  type ScoreConfigDomain,
} from "@langfuse/shared";
import type { PrismaClient } from "@langfuse/shared/src/db";

/** Display name for Lumi classify queues in Score Configs column. */
export const LUMI_CUSTOM_TAG_SCORE_CONFIG_NAME = "Custom Tag";

/** Ensures a project-level TEXT score config used as the queue binding for Classify. */
export const ensureLumiCustomTagScoreConfig = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<string> => {
  const existing = await prisma.scoreConfig.findFirst({
    where: {
      projectId,
      name: LUMI_CUSTOM_TAG_SCORE_CONFIG_NAME,
      isArchived: false,
    },
    select: { id: true },
  });

  if (existing) return existing.id;

  const created = await prisma.scoreConfig.create({
    data: {
      projectId,
      name: LUMI_CUSTOM_TAG_SCORE_CONFIG_NAME,
      dataType: ScoreConfigDataType.TEXT,
      description: "Lumi Classify custom tag annotation",
    },
    select: { id: true },
  });

  return created.id;
};

const loadLumiCustomTagScoreConfig = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<ScoreConfigDomain> => {
  const configId = await ensureLumiCustomTagScoreConfig({ prisma, projectId });
  const config = await prisma.scoreConfig.findFirst({
    where: {
      id: configId,
      projectId,
    },
  });

  if (!config) {
    throw new Error("Custom Tag score config not found after ensure.");
  }

  const [validated] = filterAndValidateDbScoreConfigList([config]);
  if (!validated) {
    throw new Error("Custom Tag score config failed validation.");
  }

  return validated;
};

const hasCustomTagScoreConfigOnly = (
  scoreConfigIds: string[],
  customTagConfigId: string,
): boolean =>
  scoreConfigIds.length === 1 && scoreConfigIds[0] === customTagConfigId;

/** Rewrites legacy queue scoreConfigIds to the Lumi Custom Tag config. */
export const migrateProjectQueuesToCustomTagScoreConfig = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<number> => {
  const customTagConfigId = await ensureLumiCustomTagScoreConfig({
    prisma,
    projectId,
  });

  const queues = await prisma.annotationQueue.findMany({
    where: { projectId },
    select: { id: true, scoreConfigIds: true },
  });

  const queueIdsToMigrate = queues
    .filter(
      (queue) =>
        !hasCustomTagScoreConfigOnly(queue.scoreConfigIds, customTagConfigId),
    )
    .map((queue) => queue.id);

  if (queueIdsToMigrate.length === 0) {
    return 0;
  }

  await prisma.annotationQueue.updateMany({
    where: {
      projectId,
      id: { in: queueIdsToMigrate },
    },
    data: {
      scoreConfigIds: [customTagConfigId],
    },
  });

  return queueIdsToMigrate.length;
};

export const migrateQueueToCustomTagScoreConfig = async ({
  prisma,
  projectId,
  queueId,
}: {
  prisma: PrismaClient;
  projectId: string;
  queueId: string;
}): Promise<boolean> => {
  const customTagConfigId = await ensureLumiCustomTagScoreConfig({
    prisma,
    projectId,
  });

  const queue = await prisma.annotationQueue.findFirst({
    where: { id: queueId, projectId },
    select: { scoreConfigIds: true },
  });

  if (!queue) {
    return false;
  }

  if (hasCustomTagScoreConfigOnly(queue.scoreConfigIds, customTagConfigId)) {
    return false;
  }

  await prisma.annotationQueue.update({
    where: { id: queueId, projectId },
    data: { scoreConfigIds: [customTagConfigId] },
  });

  return true;
};

export const resolveLumiQueueScoreConfigIds = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<string[]> => {
  const config = await loadLumiCustomTagScoreConfig({ prisma, projectId });
  return [config.id];
};

export const resolveLumiQueueScoreConfigsForDisplay = async ({
  prisma,
  projectId,
}: {
  prisma: PrismaClient;
  projectId: string;
}): Promise<ScoreConfigDomain[]> => {
  const config = await loadLumiCustomTagScoreConfig({ prisma, projectId });
  return [config];
};
