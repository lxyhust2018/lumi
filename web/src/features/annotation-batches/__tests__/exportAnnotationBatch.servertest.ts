import {
  buildAnnotationBatchCsv,
  buildExportRows,
  formatAnnotationLabel,
  formatAnnotationLabels,
} from "../server/exportAnnotationBatch";

const labels = [
  {
    groupCode: "REVC",
    groupName: "事实性",
    labelId: "R-FACT-1",
    labelName: "幻觉",
  },
  {
    groupCode: "FMT",
    groupName: "格式",
    labelId: "R-FMT-1",
    labelName: "格式错误",
  },
];

describe("exportAnnotationBatch", () => {
  it("formats label displays as group code plus [id] name", () => {
    expect(formatAnnotationLabel(labels[0])).toBe("REVC：[R-FACT-1] 幻觉");
    expect(formatAnnotationLabels(labels)).toBe(
      "REVC：[R-FACT-1] 幻觉; FMT：[R-FMT-1] 格式错误",
    );
  });

  it("preserves original columns and appends annotation columns", () => {
    const result = buildExportRows(["question_id", "model_id", "prompt1"], [
      {
        rawData: {
          question_id: "Q1",
          model_id: "m1",
          prompt1: "hello",
        },
        labels,
        comment: "needs review",
        annotator: "user-1",
        completedAt: "2026-01-01T00:00:00.000Z",
        status: "COMPLETED",
      },
    ]);

    expect(result.headers.slice(0, 3)).toEqual([
      "question_id",
      "model_id",
      "prompt1",
    ]);
    expect(result.headers).toContain("annotation_label_display");
    expect(result.data[0].slice(0, 3)).toEqual(["Q1", "m1", "hello"]);
    expect(result.data[0][3]).toBe(
      "REVC：[R-FACT-1] 幻觉; FMT：[R-FMT-1] 格式错误",
    );
  });

  it("escapes csv values", () => {
    const csv = buildAnnotationBatchCsv(["question_id", "prompt1"], [
      {
        rawData: {
          question_id: "Q1",
          prompt1: "hello, \"world\"",
        },
        labels: [],
      },
    ]);

    expect(csv).toContain('"hello, ""world"""');
  });
});
