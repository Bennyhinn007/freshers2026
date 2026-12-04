import "server-only";
import { mapPublicEvent, mapPublicResults } from "@/lib/domain/mappers";
import type { PublicEvent, PublicResults } from "@/lib/domain/types";
import { supabaseRpc } from "./rpc";
import { createAnonClient, participantPhotoUrl } from "./supabase";

/** Public event data: event info, status, turnout and candidates. No voter data. */
export async function getPublicEvent(slug: string): Promise<PublicEvent | null> {
  const rpc = supabaseRpc(createAnonClient());
  const raw = await rpc.call("get_public_event", { p_event_slug: slug });
  return mapPublicEvent(raw, participantPhotoUrl);
}

/** Tallies are only returned by the database once the event is REVEALED. */
export async function getPublicResults(slug: string): Promise<PublicResults | null> {
  const rpc = supabaseRpc(createAnonClient());
  const raw = await rpc.call("get_public_results", { p_event_slug: slug });
  return mapPublicResults(raw, participantPhotoUrl);
}
