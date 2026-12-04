import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageContainer({ children, className, wide }: { children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <main className={cn("mx-auto w-full flex-1 px-4 py-6", wide ? "max-w-6xl" : "max-w-3xl", className)}>{children}</main>
  );
}

export function PageTitle({ children, description }: { children: ReactNode; description?: ReactNode }) {
  return (
    <div className="mb-6 space-y-1">
      <h1 className="text-2xl font-semibold">{children}</h1>
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}
