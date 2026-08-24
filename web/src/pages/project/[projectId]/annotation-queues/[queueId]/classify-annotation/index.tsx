import { useRouter } from "next/router";
import { ClassifyAnnotationPage } from "@/src/features/annotation-queues/components/classify/ClassifyAnnotationPage";

export default function ClassifyAnnotationRoute() {
  const router = useRouter();
  const projectId = router.query.projectId as string;
  const queueId = router.query.queueId as string;
  const initialSessionId =
    typeof router.query.sessionId === "string"
      ? router.query.sessionId
      : undefined;
  const initialTurn =
    typeof router.query.turn === "string" ? router.query.turn : undefined;

  if (!projectId || !queueId) return null;

  return (
    <ClassifyAnnotationPage
      projectId={projectId}
      annotationQueueId={queueId}
      initialSessionId={initialSessionId}
      initialTurn={initialTurn}
    />
  );
}
