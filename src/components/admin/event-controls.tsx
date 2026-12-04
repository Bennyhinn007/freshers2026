import { transitionEventAction } from "@/app/admin/actions";
import { NEXT_EVENT_STATUS, type EventStatus } from "@/lib/domain/constants";
import { ActionForm, SubmitButton } from "./action-form";

const COPY: Record<"OPEN" | "CLOSED" | "REVEALED", { label: string; confirm: string }> = {
  OPEN: {
    label: "Open voting",
    confirm: "Open voting now? Participant names and photos will be locked and voting rules can no longer change.",
  },
  CLOSED: {
    label: "Close voting",
    confirm: "Close voting now? No further ballots will be accepted. This cannot be undone.",
  },
  REVEALED: {
    label: "Publish official results",
    confirm: "Publish the official results? Vote counts will become public on /results and /projector.",
  },
};

/** The single forward transition allowed from the current state. */
export function EventControls({ eventId, status }: { eventId: string; status: EventStatus }) {
  const next = NEXT_EVENT_STATUS[status];
  if (!next || next === "DRAFT") {
    return <p className="text-sm text-muted-foreground">Results are published. The event is complete.</p>;
  }
  const copy = COPY[next];
  return (
    <ActionForm action={transitionEventAction} confirmMessage={copy.confirm}>
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="toStatus" value={next} />
      <SubmitButton size="lg" variant={next === "CLOSED" ? "destructive" : "default"}>
        {copy.label}
      </SubmitButton>
    </ActionForm>
  );
}
