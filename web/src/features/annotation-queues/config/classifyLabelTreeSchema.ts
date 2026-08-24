import { z } from "zod/v4";

export const ClassifyTagSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});

export type ClassifyTag = z.infer<typeof ClassifyTagSchema>;

export const ClassifyTagCategorySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(ClassifyTagSchema).min(1),
});

export type ClassifyTagCategory = z.infer<typeof ClassifyTagCategorySchema>;

export const ClassifyTagGroupSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  metadataField: z.string().min(1),
  categories: z.array(ClassifyTagCategorySchema).min(1),
});

export type ClassifyTagGroup = z.infer<typeof ClassifyTagGroupSchema>;

export const ClassifyLabelStorageSchema = z.object({
  badLabelField: z.string().default("manual_label"),
  goodLabelField: z.string().default("manual_label2"),
  badExplanationField: z.string().default("manual_label_explanation"),
  goodExplanationField: z.string().default("manual_label2_explanation"),
  scoreConfigNames: z
    .array(z.string())
    .default(["manual_label", "manual_label2"]),
});

export type ClassifyLabelStorage = z.infer<typeof ClassifyLabelStorageSchema>;

export const ClassifyExplanationConfigSchema = z.object({
  requireComment: z.boolean().default(false),
  commentLabel: z.string().default("标签解释"),
  commentPlaceholder: z.string().optional(),
  commentMinLength: z.number().int().min(0).optional(),
});

export type ClassifyExplanationConfig = z.infer<
  typeof ClassifyExplanationConfigSchema
>;

export const ClassifyLabelTreeConfigSchema = z.object({
  version: z.literal(2),
  storage: ClassifyLabelStorageSchema.default({
    badLabelField: "manual_label",
    goodLabelField: "manual_label2",
    badExplanationField: "manual_label_explanation",
    goodExplanationField: "manual_label2_explanation",
    scoreConfigNames: ["manual_label", "manual_label2"],
  }),
  badExplanation: ClassifyExplanationConfigSchema.default({
    requireComment: false,
    commentLabel: "坏标签解释",
    commentPlaceholder: "请说明为什么是这个坏标签组合…",
  }),
  goodExplanation: ClassifyExplanationConfigSchema.default({
    requireComment: false,
    commentLabel: "好标签解释",
    commentPlaceholder: "请说明为什么是这个好标签组合…",
  }),
  groups: z.array(ClassifyTagGroupSchema).min(1),
});

export type ClassifyLabelTreeConfig = z.infer<
  typeof ClassifyLabelTreeConfigSchema
>;

/** Classify-only custom tags stored in project metadata (team-shared). */
export const CustomClassifyTagSchema = z.object({
  id: z.string().min(1),
  groupId: z.string().min(1),
  categoryId: z.string().min(1),
  categoryTitle: z.string().min(1),
  label: z.string().min(1),
  description: z.string().default(""),
  createdAt: z.iso.datetime(),
  createdByUserId: z.string().optional(),
});

export type CustomClassifyTag = z.infer<typeof CustomClassifyTagSchema>;

export const CustomClassifyTagsSchema = z.array(CustomClassifyTagSchema);

export type CustomClassifyTags = z.infer<typeof CustomClassifyTagsSchema>;
