"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loginAction } from "@/app/admin/actions";
import { IDLE_STATE } from "@/lib/admin/action-state";
import { ActionMessage, SubmitButton } from "./action-form";

export function LoginForm() {
  const [state, formAction] = useActionState(loginAction, IDLE_STATE);
  return (
    <form action={formAction} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="username" required maxLength={254} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required maxLength={200} />
      </div>
      <SubmitButton pendingLabel="Signing in...">Sign in</SubmitButton>
      <ActionMessage state={state} />
    </form>
  );
}
