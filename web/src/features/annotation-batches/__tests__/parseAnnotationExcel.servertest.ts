import ExcelJS from "exceljs";
import { AnnotationExcelParseError, parseAnnotationExcel } from "../server/parseAnnotationExcel";

async function workbookBuffer(headers: string[], rows: unknown[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet One");
  sheet.addRow(headers);
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("parseAnnotationExcel", () => {
  it("parses required columns, dynamic prompts, output, ground truth and raw data", async () => {
    const buffer = await workbookBuffer(
      [
        "question_id",
        "model_id",
        "prompt2",
        "prompt1",
        "prompt10",
        "output",
        "ground_truth",
        "extra_col",
      ],
      [
        [
          "Q1",
          "model-a",
          "second prompt",
          "first prompt",
          "tenth prompt",
          '{"answer":"A"}',
          "expected",
          "extra",
        ],
        ["Q1", "model-b", "p2", "p1", null, "plain output", null, 42],
        ["Q2", "model-a", null, "only prompt", null, null, null, null],
      ],
    );

    const result = await parseAnnotationExcel(buffer);

    expect(result.sheetName).toBe("Sheet One");
    expect(result.originalColumns).toEqual([
      "question_id",
      "model_id",
      "prompt2",
      "prompt1",
      "prompt10",
      "output",
      "ground_truth",
      "extra_col",
    ]);
    expect(result.questions).toEqual([
      { questionId: "Q1", questionText: undefined },
      { questionId: "Q2", questionText: undefined },
    ]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({
      rowIndex: 2,
      questionId: "Q1",
      modelId: "model-a",
      inputParts: [
        { key: "prompt1", value: "first prompt" },
        { key: "prompt2", value: "second prompt" },
        { key: "prompt10", value: "tenth prompt" },
      ],
      output: { answer: "A" },
      groundTruth: "expected",
      metadata: { extra_col: "extra" },
    });
    expect(result.rows[0].rawData.extra_col).toBe("extra");
  });

  it("supports Chinese aliases and skips rows missing required values", async () => {
    const buffer = await workbookBuffer(
      ["题号", "模型", "题干", "prompt1", "回答"],
      [
        ["Q1", "m1", "Question text", "prompt", "answer"],
        ["Q2", "", "Skipped", "prompt", "answer"],
      ],
    );

    const result = await parseAnnotationExcel(buffer);

    expect(result.questions).toEqual([
      { questionId: "Q1", questionText: "Question text" },
    ]);
    expect(result.rows).toHaveLength(1);
    expect(result.warnings).toEqual([
      {
        rowIndex: 3,
        code: "missing_required_value",
        message: "Row skipped because question_id or model_id is empty.",
      },
    ]);
  });

  it("throws for missing question id column", async () => {
    const buffer = await workbookBuffer(["model_id", "prompt1"], [["m1", "p1"]]);

    await expect(parseAnnotationExcel(buffer)).rejects.toThrow(
      new AnnotationExcelParseError("Missing required question_id column."),
    );
  });

  it("throws for duplicate question/model pairs", async () => {
    const buffer = await workbookBuffer(
      ["question_id", "model_id", "prompt1"],
      [
        ["Q1", "m1", "p1"],
        ["Q1", "m1", "p2"],
      ],
    );

    await expect(parseAnnotationExcel(buffer)).rejects.toThrow(
      "Duplicate question/model pair at row 3: Q1 / m1",
    );
  });

  it("handles the real template: session/turn, description row, content over think", async () => {
    const buffer = await workbookBuffer(
      [
        "session",
        "turn",
        "model",
        "prompt1",
        "prompt2",
        "prompt3",
        "GT",
        "Rubric",
        "think",
        "content",
        "manual_label",
        "manual_score",
        "auto_label",
        "auto_score",
      ],
      [
        // description row (Chinese) — must be skipped
        [
          "题号",
          "多轮轮次",
          "模型ID",
          "提示1",
          "提示2",
          "提示3",
          "标准答案",
          "评分标准",
          "思考过程",
          "模型回答",
          "人打标签",
          "手工打分",
          "机打标签",
          "机器打分",
        ],
        ["S1", "1", "gpt-4o", "p1", "p2", "p3", "ans", "rubric", "thinking", "final answer", "", "", "", ""],
        ["S1", "1", "claude", "p1", "p2", "p3", "ans", "rubric", "thinking", "claude answer", "", "", "", ""],
        ["S1", "2", "gpt-4o", "p1r2", "p2r2", "p3r2", "ans2", "rubric2", "think2", "ans2-out", "", "", "", ""],
      ],
    );

    const result = await parseAnnotationExcel(buffer);

    expect(result.questions).toEqual([
      { questionId: "S1#1", questionText: undefined },
      { questionId: "S1#2", questionText: undefined },
    ]);
    expect(result.rows).toHaveLength(3);
    // content wins over think for output
    expect(result.rows[0]).toMatchObject({
      questionId: "S1#1",
      modelId: "gpt-4o",
      output: "final answer",
      groundTruth: "ans",
    });
    // think + Rubric land in metadata
    expect(result.rows[0].metadata).toMatchObject({
      think: "thinking",
      Rubric: "rubric",
    });
    // original columns preserved including manual_label etc.
    expect(result.originalColumns).toContain("manual_label");
    expect(result.originalColumns).toContain("auto_score");
  });
});
