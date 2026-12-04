export interface ActionState {
  status: "idle" | "success" | "error";
  message: string;
  details?: string[];
}

export const IDLE_STATE: ActionState = { status: "idle", message: "" };
