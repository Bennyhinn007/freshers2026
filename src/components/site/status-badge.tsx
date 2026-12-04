import { Badge } from "@/components/ui/badge";
import { EVENT_STATUS_LABELS, type EventStatus } from "@/lib/domain/constants";

const VARIANT: Record<EventStatus, "default" | "secondary" | "outline" | "destructive"> = {
  DRAFT: "outline",
  OPEN: "default",
  CLOSED: "secondary",
  REVEALED: "default",
};

export function StatusBadge({ status }: { status: EventStatus }) {
  return <Badge variant={VARIANT[status]}>{EVENT_STATUS_LABELS[status]}</Badge>;
}
