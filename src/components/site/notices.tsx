import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function Notice({
  title,
  children,
  tone = "default",
}: {
  title: string;
  children?: ReactNode;
  tone?: "default" | "destructive";
}) {
  return (
    <Alert variant={tone}>
      <AlertTitle>{title}</AlertTitle>
      {children ? <AlertDescription>{children}</AlertDescription> : null}
    </Alert>
  );
}

export function ServiceUnavailable() {
  return (
    <Notice title="Service unavailable" tone="destructive">
      The voting service could not be reached or is not configured. Please try again shortly.
    </Notice>
  );
}

export function LoadingBlock({ label = "Loading..." }: { label?: string }) {
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {label}
    </p>
  );
}
