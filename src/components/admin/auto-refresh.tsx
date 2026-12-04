"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the current admin page periodically (live counts while voting is open). */
export function AutoRefresh({ intervalMs = 10_000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(id);
  }, [router, intervalMs]);
  return <p className="text-xs text-muted-foreground">Auto-refreshing every {Math.round(intervalMs / 1000)} s.</p>;
}
