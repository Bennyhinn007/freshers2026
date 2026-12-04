"use client";

import { useCallback, useState } from "react";
import { FortisNotice } from "@/components/fortis/notice";
import { matchesIdentityPattern, normalizeIdentity, normalizePersonName } from "@/lib/domain/identity";
import { normalizeVotingCode } from "@/lib/domain/voting-code";
import { CONFIRMATION_STORAGE_KEY, postVoteApi, type StoredConfirmation, type VoteApiFailure } from "@/lib/client/vote-api";
import { CategorySection } from "./category-section";
import { ConfirmDialog } from "./confirm-dialog";
import { IdentityFields } from "./identity-fields";
import { SubmitBar } from "./submit-bar";
import { EMPTY_VOTER, isFacultyEntry, voterPayload, type BallotCategory, type VoterDetails } from "./types";

interface Props {
  categories: BallotCategory[];
  usnPattern: string;
  codesRequired: boolean;
}

type Banner = { tone: "error" | "info"; title: string; body: string } | null;

/** Turns API failures into voter-friendly copy (faculty and students get different duplicate messages). */
function describeFailure(failure: VoteApiFailure, faculty: boolean): { field?: "fullName" | "usn" | "code"; banner: Banner; closed?: boolean } {
  switch (failure.error) {
    case "ALREADY_VOTED":
      return faculty
        ? {
            field: "fullName",
            banner: {
              tone: "error",
              title: "A ballot has already been recorded for this name",
              body: "Each faculty member can vote once. If a colleague shares your name, please enter your full name with initials exactly as in college records, or contact the organisers.",
            },
          }
        : {
            field: "usn",
            banner: {
              tone: "error",
              title: "This USN has already voted",
              body: "Each USN can vote only once and ballots cannot be changed. If you have not voted, please contact the organisers.",
            },
          };
    case "NOT_ELIGIBLE":
    case "IDENTITY_MISMATCH":
      return {
        field: faculty ? "fullName" : "usn",
        banner: {
          tone: "error",
          title: "Details not found on the voter list",
          body: faculty
            ? "Please enter your full name exactly as registered with the department, or contact the organisers."
            : "Please check your USN, or contact the organisers if you believe this is a mistake.",
        },
      };
    case "INVALID_USN":
      return { field: "usn", banner: null };
    case "INVALID_NAME":
    case "INVALID_FACULTY_ID":
      return { field: "fullName", banner: null };
    case "INVALID_CODE":
    case "CODE_ALREADY_USED":
    case "CODE_NOT_FOR_IDENTITY":
      return { field: "code", banner: { tone: "error", title: "Voting code problem", body: failure.message } };
    case "EVENT_NOT_OPEN":
      return { closed: true, banner: { tone: "info", title: "Voting is closed", body: "The ballot is not accepting votes right now." } };
    case "BALLOT_LIMIT_REACHED":
      return { closed: true, banner: { tone: "info", title: "All ballots have been cast", body: failure.message } };
    case "INVALID_BALLOT":
      return { banner: { tone: "error", title: "Please review your choices", body: "Choose exactly one candidate in each of the four categories." } };
    case "RATE_LIMITED":
      return {
        banner: {
          tone: "error",
          title: "Too many attempts",
          body: `Please wait ${failure.retryAfter ? `about ${Math.max(1, Math.ceil(failure.retryAfter / 60))} minute(s)` : "a few minutes"} and try again.`,
        },
      };
    case "INVALID_REQUEST":
      return { banner: { tone: "error", title: "Please check your details", body: "Some details are missing or invalid." } };
    default:
      return {
        banner: {
          tone: "error",
          title: "We could not submit your vote",
          body: `${failure.message} You can safely try again; you will never be counted twice.`,
        },
      };
  }
}

export function VoteFlow({ categories, usnPattern, codesRequired }: Props) {
  const [details, setDetails] = useState<VoterDetails>(EMPTY_VOTER);
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<Banner>(null);
  const [closed, setClosed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  // One idempotency key per confirmed ballot; reused by every retry of it.
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const done = categories.filter((c) => selections[c.id]).length;
  const faculty = isFacultyEntry(details.usn);

  const updateDetails = (next: VoterDetails) => {
    setDetails(next);
    if (Object.keys(errors).length) setErrors({});
    setIdempotencyKey("");
  };

  const select = (categoryId: string, participantId: string) => {
    setSelections((s) => ({ ...s, [categoryId]: participantId }));
    setIdempotencyKey("");
  };

  function validateLocally(): Record<string, string> {
    const e: Record<string, string> = {};
    const name = normalizePersonName(details.fullName);
    if (name.length < 2) e.fullName = "Please enter your full name.";
    else if (!/[A-Za-z]/.test(name)) e.fullName = "Please enter a valid name.";
    if (!details.usn.trim()) e.usn = "Please enter your USN.";
    else if (!faculty && !matchesIdentityPattern(normalizeIdentity(details.usn), usnPattern)) e.usn = "Please enter a valid USN, for example 3GN23IC001.";
    if (codesRequired && !normalizeVotingCode(details.code)) e.code = "Enter the 12-character code from your voting slip.";
    return e;
  }

  function applyFailure(failure: VoteApiFailure) {
    const outcome = describeFailure(failure, faculty);
    if (outcome.closed) setClosed(true);
    const fieldErrors: Record<string, string> = {};
    if (outcome.field) {
      fieldErrors[outcome.field] =
        outcome.field === "usn" && failure.error === "INVALID_USN"
          ? "Please enter a valid USN, for example 3GN23IC001."
          : outcome.field === "fullName" && !outcome.banner
            ? "Please enter a valid full name."
            : outcome.banner
              ? "Please check this entry."
              : failure.message;
    }
    if (failure.fieldErrors?.fullName) fieldErrors.fullName = "Please enter your full name.";
    if (failure.fieldErrors?.usn) fieldErrors.usn = "Please enter a valid USN.";
    setErrors(fieldErrors);
    setBanner(outcome.banner);
    if (outcome.field || outcome.banner) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleSubmitClick() {
    setBanner(null);
    const local = validateLocally();
    setErrors(local);
    const firstMissing = categories.find((c) => !selections[c.id]);
    if (Object.keys(local).length > 0) {
      document.getElementById(Object.keys(local)[0]!)?.focus();
      document.getElementById("identity")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (firstMissing) {
      setShowMissing(true);
      document.getElementById(`section-${firstMissing.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    // Check eligibility and duplicates before showing the confirmation.
    setChecking(true);
    const verified = await postVoteApi("/api/vote/verify", voterPayload(details, codesRequired), { retries: 2 });
    setChecking(false);
    if (!verified.ok) {
      applyFailure(verified);
      return;
    }
    if (!idempotencyKey) setIdempotencyKey(crypto.randomUUID());
    setDialogError(null);
    setDialogOpen(true);
  }

  async function handleConfirm() {
    const key = idempotencyKey || crypto.randomUUID();
    if (!idempotencyKey) setIdempotencyKey(key);
    setSubmitting(true);
    setDialogError(null);
    setStatusMessage(null);
    const result = await postVoteApi(
      "/api/vote/submit",
      { ...voterPayload(details, codesRequired), selections: categories.map((c) => selections[c.id]), idempotencyKey: key },
      { retries: 4, onRetry: (attempt) => setStatusMessage(`Connection is slow, retrying safely (attempt ${attempt + 1})...`) },
    );
    setStatusMessage(null);

    if (result.ok) {
      const stored: StoredConfirmation = {
        confirmation: result.confirmation ?? "",
        submittedAt: result.submittedAt ?? null,
        alreadyRecorded: result.status === "ALREADY_RECORDED",
      };
      try {
        sessionStorage.setItem(CONFIRMATION_STORAGE_KEY, JSON.stringify({ ...stored, name: normalizePersonName(details.fullName) }));
      } catch {
        // ignore: success page then shows the generic confirmation
      }
      // Full navigation clears the voter's details from memory (shared phones).
      window.location.replace("/success");
      return;
    }

    setSubmitting(false);
    if (result.error === "NETWORK_ERROR" || result.error === "SERVER_BUSY" || result.error === "SERVER_ERROR") {
      setDialogError("We could not reach the server. Please press Confirm again; your vote will never be counted twice.");
      return;
    }
    setDialogOpen(false);
    applyFailure(result);
  }

  const closeDialog = useCallback(() => setDialogOpen(false), []);

  return (
    <div className="space-y-4 sm:space-y-5">
      {banner ? <FortisNotice tone={banner.tone} title={banner.title}>{banner.body}</FortisNotice> : null}

      <section id="identity" aria-labelledby="identity-title" className="fortis-panel scroll-mt-24 p-5 sm:p-7">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <p className="fortis-eyebrow">Voter details</p>
            <h2 id="identity-title" className="fortis-heading mt-2 text-[1.35rem] leading-tight sm:text-2xl">
              Tell us who you are
            </h2>
          </div>
          <span className="hidden text-xs fortis-muted sm:block">Both fields required</span>
        </div>
        <IdentityFields value={details} onChange={updateDetails} errors={errors} disabled={closed || submitting} showCode={codesRequired} />
      </section>

      <div className="grid gap-6 sm:gap-7 lg:grid-cols-2">
      {categories.map((category, index) => (
        <CategorySection
          key={category.id}
          category={category}
          index={index}
          selectedId={selections[category.id]}
          onSelect={(participantId) => select(category.id, participantId)}
          disabled={closed || submitting}
          highlightMissing={showMissing}
        />
      ))}
      </div>

      <SubmitBar done={done} total={categories.length} pending={checking} disabled={closed} onSubmit={handleSubmitClick} />

      <ConfirmDialog
        open={dialogOpen}
        voterName={normalizePersonName(details.fullName)}
        categories={categories}
        selections={selections}
        pending={submitting}
        statusMessage={statusMessage}
        error={dialogError}
        onConfirm={handleConfirm}
        onCancel={closeDialog}
      />
    </div>
  );
}
