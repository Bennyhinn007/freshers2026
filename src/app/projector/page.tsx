import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { headers } from "next/headers";
import { ProjectorBoard } from "@/components/projector/projector-board";
import { LoadingBlock, Notice, ServiceUnavailable } from "@/components/site/notices";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { getPublicEvent, getPublicResults } from "@/lib/server/public-data";
import { getVoteUrl } from "@/lib/server/qr";

export const metadata: Metadata = { title: "Projector" };

export default function ProjectorPage() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <Projector />
    </Suspense>
  );
}

async function Projector() {
  await connection();
  const slug = getPrimaryEventSlug();
  let data;
  let results = null;
  try {
    data = await getPublicEvent(slug);
    if (data?.event.status === "REVEALED") {
      const published = await getPublicResults(slug);
      results = published?.published ? published.results : null;
    }
  } catch (error) {
    logError("page.projector_error", error);
    return (
      <div className="p-6">
        <ServiceUnavailable />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="p-6">
        <Notice title="Event not found" />
      </div>
    );
  }

  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const proto = requestHeaders.get("x-forwarded-proto") ?? "https";
  const voteUrl = getVoteUrl(host ? `${proto}://${host}` : undefined);

  return (
    <ProjectorBoard
      initial={{
        event: {
          name: data.event.name,
          college: data.event.college,
          department: data.event.department,
          status: data.event.status,
        },
        ballotsCast: data.ballotsCast,
        results,
      }}
      qrSrc="/api/qr?format=svg"
      voteUrl={voteUrl}
    />
  );
}
