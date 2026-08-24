import {
  classifyTraceModel,
  MODEL_GROUPS,
  type ModelGroupKey,
} from "@/src/features/annotation-queues/lib/modelGroups";
import { normalizeModelForMatching } from "@/src/features/annotation-queues/lib/modelNameNormalization";

export type ClassifyPendingItem = {
  id: string;
  objectId: string;
  objectType: string;
  traceId: string | null;
  model: string | null;
  sessionId: string;
  turn: string;
  modelGroup: ModelGroupKey | null;
  tagGroupCount: number;
  status: "PENDING" | "COMPLETED";
};

export type ClassifyQuestionGroup = {
  questionKey: string;
  sessionId: string;
  turn: string;
  items: ClassifyPendingItem[];
  pendingCount: number;
};

export type ClassifyModelGroupSlice = {
  /** Stable key for tabs — normalized raw model name, or model group fallback. */
  modelKey: string;
  /** Display label for the model tab. */
  modelLabel: string;
  modelGroup: ModelGroupKey | null;
  /** @deprecated Use modelLabel — kept for existing callers. */
  label: string;
  /** Pending (not yet marked completed) items for this model within the question. */
  pendingItems: ClassifyPendingItem[];
  /** All items for this model within the question (including completed). */
  allItems: ClassifyPendingItem[];
};

export type ClassifyModelSidebarEntry = {
  /** Stable key — normalized raw model name or model-group fallback. */
  modelKey: string;
  modelGroup: ModelGroupKey | null;
  /** Human-readable model name for the sidebar row. */
  label: string;
  tagGroupCount: number;
  completed: boolean;
  /** Primary item to open (first pending, else first in slice). */
  itemId: string;
  /** All queue item ids in this raw-model slice (for active highlighting). */
  itemIds: string[];
};

const normalizeModelKey = (item: ClassifyPendingItem): string => {
  const raw = item.model?.trim();
  if (raw) return normalizeModelForMatching(raw);
  if (item.modelGroup) return item.modelGroup;
  return "unknown";
};

const modelLabelForItem = (item: ClassifyPendingItem): string => {
  const raw = item.model?.trim();
  if (raw) return raw;
  if (!item.modelGroup) return "Unknown";
  return (
    MODEL_GROUPS.find((group) => group.key === item.modelGroup)?.label ??
    item.modelGroup
  );
};

const sortClassifyItemsByTurn = (
  items: ClassifyPendingItem[],
): ClassifyPendingItem[] =>
  [...items].sort((left, right) => compareClassifyTurn(left.turn, right.turn));

const UNKNOWN_SESSION = "__unknown_session__";
const UNKNOWN_TURN = "__unknown_turn__";

export const normalizeClassifySessionId = (
  sessionId: string | null | undefined,
) => sessionId?.trim() || UNKNOWN_SESSION;

export const normalizeClassifyTurn = (turn: string | null | undefined) =>
  turn?.trim() || UNKNOWN_TURN;

/** Human-readable turn for UI; missing/unknown turns show as "-". */
export const formatClassifyTurnForDisplay = (
  turn: string | null | undefined,
): string => {
  const normalized = turn?.trim();
  if (!normalized || normalized === UNKNOWN_TURN) return "-";
  return normalized;
};

export const buildClassifyQuestionKey = (
  sessionId: string | null | undefined,
  turn: string | null | undefined,
): string =>
  `${normalizeClassifySessionId(sessionId)}::${normalizeClassifyTurn(turn)}`;

export const parseClassifyQuestionKey = (
  questionKey: string,
): { sessionId: string; turn: string } => {
  const separatorIndex = questionKey.indexOf("::");
  if (separatorIndex === -1) {
    return {
      sessionId: questionKey.trim() || UNKNOWN_SESSION,
      turn: UNKNOWN_TURN,
    };
  }

  return {
    sessionId: questionKey.slice(0, separatorIndex).trim() || UNKNOWN_SESSION,
    turn: questionKey.slice(separatorIndex + 2).trim() || UNKNOWN_TURN,
  };
};

export const compareClassifyTurn = (left: string, right: string): number => {
  const leftNum = Number.parseInt(left, 10);
  const rightNum = Number.parseInt(right, 10);
  if (!Number.isNaN(leftNum) && !Number.isNaN(rightNum)) {
    return leftNum - rightNum;
  }
  return left.localeCompare(right);
};

const modelGroupOrder = (key: ModelGroupKey | null): number => {
  if (!key) return MODEL_GROUPS.length + 1;
  const index = MODEL_GROUPS.findIndex((group) => group.key === key);
  return index >= 0 ? index : MODEL_GROUPS.length;
};

/** Sort items within one question: model group, raw model, then turn. */
export const sortClassifyItemsForQuestion = (
  items: ClassifyPendingItem[],
): ClassifyPendingItem[] =>
  [...items].sort((left, right) => {
    const modelDiff =
      modelGroupOrder(left.modelGroup) - modelGroupOrder(right.modelGroup);
    if (modelDiff !== 0) return modelDiff;
    const rawModelDiff = (left.model ?? "").localeCompare(right.model ?? "");
    if (rawModelDiff !== 0) return rawModelDiff;
    return compareClassifyTurn(left.turn, right.turn);
  });

export const buildQuestionGroups = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
): ClassifyQuestionGroup[] => {
  const questionOrder: string[] = [];
  const itemsByQuestion = new Map<string, ClassifyPendingItem[]>();

  for (const item of items) {
    const questionKey = buildClassifyQuestionKey(item.sessionId, item.turn);
    if (!itemsByQuestion.has(questionKey)) {
      itemsByQuestion.set(questionKey, []);
      questionOrder.push(questionKey);
    }
    itemsByQuestion.get(questionKey)!.push(item);
  }

  return questionOrder.map((questionKey) => {
    const questionItems = sortClassifyItemsForQuestion(
      itemsByQuestion.get(questionKey) ?? [],
    );
    const [sessionId, turn] = questionKey.split("::");
    return {
      questionKey,
      sessionId: sessionId ?? UNKNOWN_SESSION,
      turn: turn ?? UNKNOWN_TURN,
      items: questionItems,
      pendingCount: questionItems.filter((item) => !completedIds.has(item.id))
        .length,
    };
  });
};

export const getPendingItemsForQuestion = (
  items: ClassifyPendingItem[],
  questionKey: string,
  completedIds: ReadonlySet<string>,
): ClassifyPendingItem[] =>
  sortClassifyItemsForQuestion(
    items.filter(
      (item) =>
        buildClassifyQuestionKey(item.sessionId, item.turn) === questionKey &&
        !completedIds.has(item.id),
    ),
  );

/** Group items within one question by raw model name (same model → one tab, multiple turns). */
export const sliceQuestionByModel = (
  sessionItems: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
): ClassifyModelGroupSlice[] => {
  const byModel = new Map<string, ClassifyPendingItem[]>();
  for (const item of sessionItems) {
    const key = normalizeModelKey(item);
    if (key === "unknown" && !item.model?.trim() && !item.modelGroup) continue;
    const bucket = byModel.get(key) ?? [];
    bucket.push(item);
    byModel.set(key, bucket);
  }

  return Array.from(byModel.entries())
    .map(([modelKey, modelItems]) => {
      const sortedItems = sortClassifyItemsForQuestion(modelItems);
      const representative = sortedItems[0]!;
      const allItems = sortClassifyItemsByTurn(sortedItems);
      const modelLabel = modelLabelForItem(representative);
      return {
        modelKey,
        modelLabel,
        modelGroup: representative.modelGroup,
        label: modelLabel,
        allItems,
        pendingItems: allItems.filter((item) => !completedIds.has(item.id)),
      };
    })
    .sort((left, right) => {
      const modelDiff =
        modelGroupOrder(left.modelGroup) - modelGroupOrder(right.modelGroup);
      if (modelDiff !== 0) return modelDiff;
      return left.modelLabel.localeCompare(right.modelLabel);
    });
};

export const buildModelSidebarEntries = (
  questionItems: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
): ClassifyModelSidebarEntry[] =>
  sliceQuestionByModel(questionItems, completedIds).map((slice) => {
    const targetItem = slice.pendingItems[0] ?? slice.allItems[0];
    const tagGroupCount = slice.allItems.reduce(
      (max, item) => Math.max(max, item.tagGroupCount),
      0,
    );
    return {
      modelKey: slice.modelKey,
      modelGroup: slice.modelGroup,
      label: slice.modelLabel,
      tagGroupCount,
      completed: slice.allItems.every((item) => completedIds.has(item.id)),
      itemId: targetItem?.id ?? "",
      itemIds: slice.allItems.map((item) => item.id),
    };
  });

export const findFirstPendingItem = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
): ClassifyPendingItem | null => {
  for (const group of buildQuestionGroups(items, completedIds)) {
    const pending = getPendingItemsForQuestion(
      items,
      group.questionKey,
      completedIds,
    );
    if (pending[0]) return pending[0];
  }
  return null;
};

export const findNextClassifyItemId = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
  currentItemId: string | null,
): string | null => findNextQuestionItemId(items, completedIds, currentItemId);

export const findNextQuestionItemId = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
  currentItemId: string | null,
): string | null => {
  const questionGroups = buildQuestionGroups(items, completedIds);
  if (questionGroups.length === 0) return null;

  if (!currentItemId) {
    for (const group of questionGroups) {
      if (group.pendingCount === 0) continue;
      return (
        getPendingItemsForQuestion(items, group.questionKey, completedIds)[0]
          ?.id ?? null
      );
    }
    return null;
  }

  const current = items.find((item) => item.id === currentItemId);
  if (!current) return findFirstPendingItem(items, completedIds)?.id ?? null;

  const currentQuestionKey = buildClassifyQuestionKey(
    current.sessionId,
    current.turn,
  );
  const currentGroupIndex = questionGroups.findIndex(
    (group) => group.questionKey === currentQuestionKey,
  );

  for (let i = currentGroupIndex + 1; i < questionGroups.length; i++) {
    const group = questionGroups[i]!;
    if (group.pendingCount === 0) continue;
    return (
      getPendingItemsForQuestion(items, group.questionKey, completedIds)[0]
        ?.id ?? null
    );
  }

  return null;
};

export const findPreviousQuestionItemId = (
  items: ClassifyPendingItem[],
  currentItemId: string | null,
): string | null => {
  if (!currentItemId) return null;

  const questionGroups = buildQuestionGroups(items, new Set());
  const current = items.find((item) => item.id === currentItemId);
  if (!current) return null;

  const currentQuestionKey = buildClassifyQuestionKey(
    current.sessionId,
    current.turn,
  );
  const currentGroupIndex = questionGroups.findIndex(
    (group) => group.questionKey === currentQuestionKey,
  );
  if (currentGroupIndex <= 0) return null;

  const previousGroup = questionGroups[currentGroupIndex - 1]!;
  return previousGroup.items[0]?.id ?? null;
};

export const findPreviousClassifyItemId = (
  items: ClassifyPendingItem[],
  _completedIds: ReadonlySet<string>,
  currentItemId: string | null,
  _visitedItemIds: readonly string[],
): string | null => findPreviousQuestionItemId(items, currentItemId);

export const findFirstItemForQuestion = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
  sessionId: string,
  turn?: string | null,
): ClassifyPendingItem | null => {
  const normalizedSession = normalizeClassifySessionId(sessionId);
  const normalizedTurn =
    turn === undefined ? null : normalizeClassifyTurn(turn);
  const questionKey =
    normalizedTurn === null
      ? buildQuestionGroups(items, completedIds).find(
          (group) => group.sessionId === normalizedSession,
        )?.questionKey
      : buildClassifyQuestionKey(normalizedSession, normalizedTurn);

  if (!questionKey) return null;

  const pending = getPendingItemsForQuestion(items, questionKey, completedIds);
  if (pending[0]) return pending[0];

  const questionItems = sortClassifyItemsForQuestion(
    items.filter(
      (item) => buildClassifyQuestionKey(item.sessionId, item.turn) === questionKey,
    ),
  );
  return questionItems[0] ?? null;
};

/** @deprecated Use findFirstItemForQuestion */
export const findFirstItemForSession = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
  sessionId: string,
): ClassifyPendingItem | null =>
  findFirstItemForQuestion(items, completedIds, sessionId);

export const getCompletedItemIds = (
  items: ClassifyPendingItem[],
): Set<string> =>
  new Set(
    items.filter((item) => item.status === "COMPLETED").map((item) => item.id),
  );

export const resolveModelGroup = (
  model: string | null | undefined,
): ModelGroupKey | null => classifyTraceModel(model);

export const findFirstPendingItemForModel = (
  items: ClassifyPendingItem[],
  completedIds: ReadonlySet<string>,
  modelGroup: ModelGroupKey,
  questionKey?: string | null,
): ClassifyPendingItem | null => {
  const questionGroups = questionKey
    ? [{ questionKey }]
    : buildQuestionGroups(items, completedIds);

  for (const group of questionGroups) {
    const pending = getPendingItemsForQuestion(
      items,
      group.questionKey,
      completedIds,
    ).filter((item) => item.modelGroup === modelGroup);
    if (pending[0]) return pending[0];
  }
  return null;
};

export const findFirstItemForModelInQuestion = (
  questionItems: ClassifyPendingItem[],
  modelGroup: ModelGroupKey,
): ClassifyPendingItem | null =>
  questionItems.find((item) => item.modelGroup === modelGroup) ?? null;

/** @deprecated Use findFirstItemForModelInQuestion */
export const findFirstItemForModelInSession = findFirstItemForModelInQuestion;
