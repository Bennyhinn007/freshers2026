import { Notice } from "@/components/site/notices";
import { ConfigError } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { RpcError } from "@/lib/server/rpc";

export function AdminLoadError({ error }: { error: unknown }) {
  logError("admin.page_load_error", error);
  let message = "The data could not be loaded. Please try again.";
  if (error instanceof ConfigError) message = error.message;
  else if (error instanceof RpcError) message = error.userMessage;
  return (
    <Notice title="Could not load this page" tone="destructive">
      {message}
    </Notice>
  );
}
