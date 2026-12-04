"use client";

import { useActionState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { IDLE_STATE, type ActionState } from "@/lib/admin/action-state";
import { cn } from "@/lib/utils";

type ServerAction = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export function ActionMessage({ state }: { state: ActionState }) {
  if (state.status === "idle" || !state.message) return null;
  return (
    <div
      role={state.status === "error" ? "alert" : "status"}
      className={cn("text-sm", state.status === "error" ? "text-destructive" : "text-green-700 dark:text-green-400")}
    >
      <p>{state.message}</p>
      {state.details && state.details.length > 0 ? (
        <ul className="mt-1 max-h-48 list-disc overflow-auto pl-5 text-xs">
          {state.details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Form bound to an admin Server Action, with optional browser confirmation and
 * an inline result message. All business logic stays on the server.
 */
export function ActionForm({
  action,
  children,
  confirmMessage,
  className,
  inline,
}: {
  action: ServerAction;
  children: ReactNode;
  confirmMessage?: string;
  className?: string;
  inline?: boolean;
}) {
  const [state, formAction] = useActionState(action, IDLE_STATE);
  return (
    <div className={cn(inline ? "inline-block" : "space-y-2", className)}>
      <form
        action={formAction}
        onSubmit={(event) => {
          if (confirmMessage && !window.confirm(confirmMessage)) event.preventDefault();
        }}
        className={inline ? "flex flex-wrap items-center gap-2" : "space-y-3"}
      >
        {children}
      </form>
      <ActionMessage state={state} />
    </div>
  );
}

export function SubmitButton({
  children,
  pendingLabel = "Working...",
  variant,
  size,
}: {
  children: ReactNode;
  pendingLabel?: string;
  variant?: "default" | "outline" | "secondary" | "destructive" | "ghost";
  size?: "default" | "sm" | "lg" | "xs";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} variant={variant} size={size}>
      {pending ? pendingLabel : children}
    </Button>
  );
}
