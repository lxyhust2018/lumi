import { z } from "zod";

export const AnnotationBatchLabelOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
});

export const AnnotationBatchLabelGroupSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  children: z.array(AnnotationBatchLabelOptionSchema).min(1),
});

export const AnnotationBatchLabelConfigSchema = z
  .array(AnnotationBatchLabelGroupSchema)
  .min(1);

export const DEFAULT_ANNOTATION_BATCH_LABEL_CONFIG = [
  {
    code: "REVC",
    name: "事实性",
    children: [
      {
        id: "R-FACT-1",
        name: "幻觉",
        description: "模型生成了不存在或不符合事实的信息",
      },
    ],
  },
] satisfies z.infer<typeof AnnotationBatchLabelConfigSchema>;

export const AnnotationBatchSelectedLabelSchema = z.object({
  groupCode: z.string().min(1),
  groupName: z.string().min(1),
  labelId: z.string().min(1),
  labelName: z.string().min(1),
});

export const SaveAnnotationBatchAnnotationSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  questionRefId: z.string(),
  rowId: z.string().optional().nullable(),
  labels: z.array(AnnotationBatchSelectedLabelSchema),
  comment: z.string().optional().nullable(),
});

export const CreateAnnotationBatchFromExcelSchema = z.object({
  projectId: z.string(),
  name: z.string().min(1),
  description: z.string().optional(),
  fileName: z.string().min(1),
  fileBase64: z.string().min(1),
  labelConfigId: z.string().optional(),
});

export const AssignAnnotationBatchQuestionsSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  questionIds: z.array(z.string()).min(1),
  assignedToUserId: z.string().nullable(),
});

export const CompleteAnnotationBatchQuestionSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  questionRefId: z.string(),
});

export const ListAnnotationBatchesSchema = z.object({
  projectId: z.string(),
  page: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const GetAnnotationBatchSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
});

export const ListAnnotationBatchQuestionsSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  page: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const GetAnnotationBatchTaskSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  questionId: z.string(),
});

export const UpsertAnnotationBatchLabelConfigSchema = z.object({
  projectId: z.string(),
  configId: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional().nullable(),
  schema: AnnotationBatchLabelConfigSchema,
  isDefault: z.boolean().optional().default(false),
});

export const SetDefaultAnnotationBatchLabelConfigSchema = z.object({
  projectId: z.string(),
  configId: z.string(),
});

export const ExportAnnotationBatchSchema = z.object({
  projectId: z.string(),
  batchId: z.string(),
  format: z.enum(["xlsx", "csv"]).default("xlsx"),
});

export type AnnotationBatchLabelConfig = z.infer<
  typeof AnnotationBatchLabelConfigSchema
>;
export type AnnotationBatchSelectedLabel = z.infer<
  typeof AnnotationBatchSelectedLabelSchema
>;
