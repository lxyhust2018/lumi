import React from "react";
import { cn } from "@/src/utils/tailwind";
import {
  formatClassifyTurnForDisplay,
  type ClassifyQuestionGroup,
} from "@/src/features/annotation-queues/lib/classifyNavigation";

interface ClassifyQuestionSidebarProps {
  questions: ClassifyQuestionGroup[];
  activeQuestionKey: string | null;
  onSelect: (questionKey: string) => void;
}

export const ClassifyQuestionSidebar: React.FC<ClassifyQuestionSidebarProps> = ({
  questions,
  activeQuestionKey,
  onSelect,
}) => {
  return (
    <div className="flex h-full flex-col overflow-hidden border-r">
      <div className="text-muted-foreground px-3 py-2 text-xs font-semibold tracking-wide uppercase">
        Questions (session_id + turn)
      </div>
      <div className="flex-1 overflow-y-auto">
        {questions.length === 0 ? (
          <div className="text-muted-foreground px-3 py-2 text-sm">
            No pending questions.
          </div>
        ) : (
          questions.map((question) => {
            const active = activeQuestionKey === question.questionKey;
            const done = question.pendingCount === 0;
            return (
              <button
                key={question.questionKey}
                type="button"
                onClick={() => onSelect(question.questionKey)}
                className={cn(
                  "flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm hover:bg-muted/60",
                  active && "bg-muted font-medium",
                )}
              >
                <span className="truncate font-mono text-xs">
                  {question.sessionId} · turn {formatClassifyTurnForDisplay(question.turn)}
                </span>
                <span className="text-muted-foreground text-xs">
                  {done
                    ? "Completed"
                    : `${question.pendingCount} pending / ${question.items.length} total`}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
