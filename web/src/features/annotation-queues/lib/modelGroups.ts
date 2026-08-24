import { normalizeModelForMatching } from "@/src/features/annotation-queues/lib/modelNameNormalization";

export type ModelGroupKey =
  | "iquest"
  | "qwen"
  | "claude"
  | "gpt"
  | "deepseek";

export interface ModelGroup {
  key: ModelGroupKey;
  label: string;
  patterns: string[];
}

export const MODEL_GROUPS: ModelGroup[] = [
  {
    key: "iquest",
    label: "IQuest",
    patterns: ["iquest", "i-quest", "i_quest"],
  },
  { key: "qwen", label: "Qwen", patterns: ["qwen", "qwq"] },
  { key: "claude", label: "Claude", patterns: ["claude", "anthropic"] },
  { key: "gpt", label: "GPT", patterns: ["gpt", "openai"] },
  {
    key: "deepseek",
    label: "DeepSeek",
    patterns: ["deepseek", "deep-seek", "deep seek", "ds-v63", "ds v63"],
  },
];

export const DEFAULT_ACTIVE_MODEL: ModelGroupKey = "iquest";

export { normalizeModelForMatching } from "@/src/features/annotation-queues/lib/modelNameNormalization";

export function classifyTraceModel(model: unknown): ModelGroupKey | null {
  if (typeof model !== "string") return null;
  const normalized = normalizeModelForMatching(model);
  if (!normalized) return null;
  for (const group of MODEL_GROUPS) {
    if (group.patterns.some((pattern) => normalized.includes(pattern))) {
      return group.key;
    }
  }
  return null;
}
