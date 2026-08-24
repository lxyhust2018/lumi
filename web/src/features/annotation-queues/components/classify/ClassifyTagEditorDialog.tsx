import React, { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/src/components/ui/dialog";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import { Textarea } from "@/src/components/ui/textarea";
import type { CustomClassifyTag } from "@/src/features/annotation-queues/config/classifyLabelTreeSchema";
import { CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS } from "@/src/features/annotation-queues/lib/classifyLabelTree";
import { showErrorToast } from "@/src/features/notifications/showErrorToast";
import { showSuccessToast } from "@/src/features/notifications/showSuccessToast";

interface ClassifyTagEditorDialogProps {
  customTags?: CustomClassifyTag[];
  disabled?: boolean;
  onAddBadReasonCode: (input: {
    label: string;
    description: string;
  }) => Promise<unknown>;
  onDeleteTag?: (tagId: string) => Promise<void>;
  isAdding?: boolean;
  isDeleting?: boolean;
}

const fieldLabelClassName = "text-base font-semibold tracking-tight";
const fieldControlClassName = "h-10 w-full text-sm";

const FormField: React.FC<{
  label: string;
  hint?: string;
  children: React.ReactNode;
}> = ({ label, hint, children }) => (
  <div className="flex w-full flex-col gap-2">
    <div className="space-y-1">
      <Label className={fieldLabelClassName}>{label}</Label>
      {hint ? (
        <p className="text-muted-foreground text-xs leading-snug">{hint}</p>
      ) : null}
    </div>
    {children}
  </div>
);

export const ClassifyTagEditorDialog: React.FC<ClassifyTagEditorDialogProps> = ({
  customTags = [],
  disabled = false,
  onAddBadReasonCode,
  onDeleteTag,
  isAdding = false,
  isDeleting = false,
}) => {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");

  const badReasonCustomTags = useMemo(
    () =>
      customTags
        .filter(
          (tag) =>
            tag.groupId === "bad" &&
            tag.categoryId === CLASSIFY_BAD_TAG_REQUIRED_CATEGORY_IDS.code,
        )
        .sort((left, right) => left.label.localeCompare(right.label)),
    [customTags],
  );

  const resetForm = () => {
    setLabel("");
    setDescription("");
  };

  const handleAdd = async () => {
    if (!label.trim()) {
      showErrorToast("缺少标签名", "请填写写入 metadata 的标签名，例如 V-CLAR-1。");
      return;
    }
    if (!description.trim()) {
      showErrorToast("缺少标签描述", "请填写页面上展示的原因说明。");
      return;
    }

    try {
      await onAddBadReasonCode({
        label: label.trim(),
        description: description.trim(),
      });
      showSuccessToast({
        title: "原因码已新增",
        description: `${label.trim()} ${description.trim()}`,
      });
      resetForm();
      setOpen(false);
    } catch (error) {
      showErrorToast(
        "无法新增原因码",
        error instanceof Error ? error.message : "未知错误",
      );
    }
  };

  const handleDelete = async (tag: CustomClassifyTag) => {
    if (!onDeleteTag) return;

    try {
      await onDeleteTag(tag.id);
      showSuccessToast({
        title: "原因码已删除",
        description: `${tag.label} ${tag.description ?? ""}`.trim(),
      });
      setOpen(false);
    } catch (error) {
      showErrorToast(
        "无法删除原因码",
        error instanceof Error ? error.message : "未知错误",
      );
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) resetForm();
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          disabled={disabled}
        >
          Editor
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg gap-0 p-0">
        <DialogHeader className="px-6 py-4">
          <DialogTitle>标签编辑</DialogTitle>
        </DialogHeader>

        <DialogBody className="max-h-[70vh] overflow-y-auto px-6 py-5">
          <div className="mx-auto flex w-full max-w-[24rem] flex-col gap-5">
            {badReasonCustomTags.length > 0 ? (
              <div className="flex flex-col gap-2">
                <Label className={fieldLabelClassName}>已新增的原因码</Label>
                <div className="border-border divide-y rounded-md border">
                  {badReasonCustomTags.map((tag) => (
                    <div
                      key={tag.id}
                      className="flex items-start justify-between gap-3 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-mono">{tag.label}</span>
                          {tag.description ? (
                            <span className="text-muted-foreground ml-2 text-xs">
                              {tag.description}
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        disabled={disabled || isDeleting || !onDeleteTag}
                        onClick={() => void handleDelete(tag)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <FormField
              label="标签名"
              hint="写入 metadata 的值，例如 V-CLAR-1、R-FACT-6。"
            >
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="例如 V-CLAR-1"
                className={`${fieldControlClassName} font-mono`}
              />
            </FormField>

            <FormField
              label="标签描述"
              hint="页面上展示的解释，例如 澄清/追问不当。"
            >
              <Textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="例如 澄清/追问不当"
                rows={3}
                className="min-h-[5.5rem] w-full resize-none text-sm"
              />
            </FormField>
          </div>
        </DialogBody>

        <DialogFooter className="flex-col gap-0 px-6 py-4 sm:flex-col sm:justify-center">
          <div className="mx-auto flex w-full max-w-[24rem] flex-col gap-2">
            <Button
              type="button"
              className="h-10 w-full text-sm"
              onClick={handleAdd}
              disabled={disabled || isAdding}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              {isAdding ? "添加中..." : "添加原因码选项"}
            </Button>
            <p className="text-muted-foreground text-center text-xs">
              将添加到坏标签第 1 层，与默认原因码并列显示
            </p>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
