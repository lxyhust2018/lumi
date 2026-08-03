-- CreateEnum
CREATE TYPE "AnnotationBatchStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AnnotationBatchQuestionStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED');

-- CreateTable
CREATE TABLE "annotation_batch_label_configs" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "schema" JSONB NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annotation_batch_label_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annotation_batches" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "source_file_name" TEXT,
    "sheet_name" TEXT,
    "original_columns" JSONB NOT NULL,
    "label_config_id" TEXT,
    "created_by_user_id" TEXT,
    "status" "AnnotationBatchStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annotation_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annotation_batch_questions" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "question_id" TEXT NOT NULL,
    "question_text" TEXT,
    "status" "AnnotationBatchQuestionStatus" NOT NULL DEFAULT 'PENDING',
    "assigned_to_user_id" TEXT,
    "completed_by_user_id" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annotation_batch_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annotation_batch_rows" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "question_ref_id" TEXT NOT NULL,
    "question_id" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "row_index" INTEGER NOT NULL,
    "raw_data" JSONB NOT NULL,
    "input_parts" JSONB NOT NULL,
    "output" JSONB,
    "ground_truth" JSONB,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annotation_batch_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annotation_batch_annotations" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "question_ref_id" TEXT NOT NULL,
    "row_id" TEXT,
    "annotator_user_id" TEXT NOT NULL,
    "labels" JSONB NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annotation_batch_annotations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "annotation_batch_label_configs_project_id_idx" ON "annotation_batch_label_configs"("project_id");

-- CreateIndex
CREATE INDEX "annotation_batches_project_id_idx" ON "annotation_batches"("project_id");
CREATE INDEX "annotation_batches_created_at_idx" ON "annotation_batches"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "annotation_batch_questions_batch_id_question_id_key" ON "annotation_batch_questions"("batch_id", "question_id");
CREATE INDEX "annotation_batch_questions_project_id_batch_id_idx" ON "annotation_batch_questions"("project_id", "batch_id");
CREATE INDEX "annotation_batch_questions_assigned_to_user_id_idx" ON "annotation_batch_questions"("assigned_to_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "annotation_batch_rows_batch_id_row_index_key" ON "annotation_batch_rows"("batch_id", "row_index");
CREATE INDEX "annotation_batch_rows_batch_id_question_id_idx" ON "annotation_batch_rows"("batch_id", "question_id");
CREATE INDEX "annotation_batch_rows_batch_id_question_id_model_id_idx" ON "annotation_batch_rows"("batch_id", "question_id", "model_id");

-- CreateIndex
CREATE UNIQUE INDEX "annotation_batch_annotations_question_ref_id_row_id_annotator_user_id_key" ON "annotation_batch_annotations"("question_ref_id", "row_id", "annotator_user_id");
CREATE INDEX "annotation_batch_annotations_batch_id_question_ref_id_idx" ON "annotation_batch_annotations"("batch_id", "question_ref_id");
CREATE INDEX "annotation_batch_annotations_row_id_idx" ON "annotation_batch_annotations"("row_id");

-- AddForeignKey
ALTER TABLE "annotation_batch_label_configs" ADD CONSTRAINT "annotation_batch_label_configs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batches" ADD CONSTRAINT "annotation_batches_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batches" ADD CONSTRAINT "annotation_batches_label_config_id_fkey" FOREIGN KEY ("label_config_id") REFERENCES "annotation_batch_label_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_questions" ADD CONSTRAINT "annotation_batch_questions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_questions" ADD CONSTRAINT "annotation_batch_questions_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "annotation_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_rows" ADD CONSTRAINT "annotation_batch_rows_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_rows" ADD CONSTRAINT "annotation_batch_rows_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "annotation_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_rows" ADD CONSTRAINT "annotation_batch_rows_question_ref_id_fkey" FOREIGN KEY ("question_ref_id") REFERENCES "annotation_batch_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_annotations" ADD CONSTRAINT "annotation_batch_annotations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_annotations" ADD CONSTRAINT "annotation_batch_annotations_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "annotation_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_annotations" ADD CONSTRAINT "annotation_batch_annotations_question_ref_id_fkey" FOREIGN KEY ("question_ref_id") REFERENCES "annotation_batch_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annotation_batch_annotations" ADD CONSTRAINT "annotation_batch_annotations_row_id_fkey" FOREIGN KEY ("row_id") REFERENCES "annotation_batch_rows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
