import { z } from "zod";
import { MAX_CODE_BATCH } from "@/lib/domain/constants";

export const uuidField = z.uuid();

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(8).max(200),
});

export const transitionSchema = z.object({
  eventId: z.uuid(),
  toStatus: z.enum(["OPEN", "CLOSED", "REVEALED"]),
});

export const settingsSchema = z.object({
  eventId: z.uuid(),
  allowlistRequired: z.boolean(),
  codesRequired: z.boolean(),
  maxBallots: z.coerce.number().int().min(1).max(100000),
});

export const participantSchema = z.object({
  participantId: z.uuid(),
  displayName: z.string().trim().min(1).max(100),
  removePhoto: z.boolean(),
});

export const generateCodesSchema = z.object({
  eventId: z.uuid(),
  count: z.coerce.number().int().min(1).max(MAX_CODE_BATCH),
});

export const codeActionSchema = z.object({
  codeId: z.uuid(),
  reason: z.string().trim().max(200).optional().default(""),
});

export const assignCodeSchema = z.object({
  codeId: z.uuid(),
  identity: z.string().trim().min(3).max(30),
});

export const voterListQuerySchema = z.object({
  status: z.enum(["all", "voted", "pending"]).catch("all"),
  q: z.string().trim().max(60).catch(""),
  page: z.coerce.number().int().min(1).max(1000).catch(1),
});

export const codeListQuerySchema = z.object({
  status: z.enum(["all", "ACTIVE", "USED", "REVOKED"]).catch("all"),
  page: z.coerce.number().int().min(1).max(1000).catch(1),
});

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
