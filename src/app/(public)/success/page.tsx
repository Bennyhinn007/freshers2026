import type { Metadata } from "next";
import { SubmissionConfirmation } from "@/components/vote/submission-confirmation";

export const metadata: Metadata = { title: "Vote recorded" };

export default function SuccessPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-12">
      <SubmissionConfirmation />
    </main>
  );
}
