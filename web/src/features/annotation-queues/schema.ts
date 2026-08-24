import { z } from "zod/v4";

export {
  classifyTraceModel,
  DEFAULT_ACTIVE_MODEL,
  MODEL_GROUPS,
  normalizeModelForMatching,
  type ModelGroup,
  type ModelGroupKey,
} from "@/src/features/annotation-queues/lib/modelGroups";

export const activeModelSchema = z.enum([
  "iquest",
  "qwen",
  "claude",
  "gpt",
  "deepseek",
]);

export type ActiveModel = z.infer<typeof activeModelSchema>;

export type HumanAnnotationRowError = {
  rowIndex: number;
  message: string;
};
