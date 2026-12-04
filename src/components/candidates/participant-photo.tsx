import Image from "next/image";
import { cn } from "@/lib/utils";

/** Participant photo with an initials fallback. Photos are served as-is from Supabase Storage. */
export function ParticipantPhoto({
  name,
  url,
  size = 56,
  className,
}: {
  name: string;
  url: string | null;
  size?: number;
  className?: string;
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  if (url) {
    return (
      <Image
        src={url}
        alt={`Photo of ${name}`}
        width={size}
        height={size}
        unoptimized
        className={cn("shrink-0 rounded-md border object-cover", className)}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center rounded-md border bg-muted text-sm font-medium", className)}
      style={{ width: size, height: size }}
    >
      {initials || "?"}
    </div>
  );
}
