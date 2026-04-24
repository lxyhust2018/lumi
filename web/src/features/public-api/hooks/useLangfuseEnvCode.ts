import { useUiCustomization } from "@/src/ee/features/ui-customization/useUiCustomization";
import { env } from "@/src/env.mjs";

export function useLangfuseEnvCode(keys?: {
  secretKey: string;
  publicKey: string;
}): string {
  const uiCustomization = useUiCustomization();
  const baseUrl = `${uiCustomization?.hostname ?? window.origin}${env.NEXT_PUBLIC_BASE_PATH ?? ""}`;

  if (keys) {
    return `LUMI_SECRET_KEY="${keys.secretKey}"
LUMI_PUBLIC_KEY="${keys.publicKey}"
LUMI_BASE_URL="${baseUrl}"`;
  }

  return `LUMI_SECRET_KEY="sk-lf-..."
LUMI_PUBLIC_KEY="pk-lf-..."
LUMI_BASE_URL="${baseUrl}"`;
}
