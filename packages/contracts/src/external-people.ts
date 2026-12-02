import { z } from "zod";
import { deferredZodSchema } from "./deferred-zod-schema";

/** Product limit explicitly set to 10,000 people per activity (2026-10-19). */
export const MAX_EXTERNAL_PEOPLE = 10_000;

const ExternalPersonEmailSchema = deferredZodSchema(() => z.string().email().max(254));

export const ExternalPersonSchema = deferredZodSchema(() => z.strictObject({
  provider: z.string().min(1).max(80),
  providerTenantId: z.string().min(1).max(200).nullable(),
  providerUserId: z.string().min(1).max(200).nullable(),
  handle: z.string().min(1).max(200).nullable(),
  email: ExternalPersonEmailSchema.nullable(),
  displayName: z.string().min(1).max(180).nullable(),
  role: z.string().min(1).max(80),
  sourceText: z.string().min(1).max(1000),
}));

export type ExternalPerson = z.infer<typeof ExternalPersonSchema>;

const PERSON_ID_MAX = 200;
const DISPLAY_NAME_MAX = 180;
const SOURCE_TEXT_MAX = 1_000;

/**
 * The one way an adapter builds a person from provider data: every value is
 * fitted to `ExternalPersonSchema`, so no provider value can fail the activity
 * that carries it. An empty or rejected email, id or handle becomes null (a
 * shortened identifier would name someone else); a display name and the
 * evidence text are shortened. Returns null when nothing identifies the person.
 */
export function externalPerson(input: {
  provider: string;
  providerTenantId: string | null;
  providerUserId?: string | null | undefined;
  handle?: string | null | undefined;
  email?: string | null | undefined;
  displayName?: string | null | undefined;
  role: string;
  sourceText: string;
}): ExternalPerson | null {
  const providerUserId = boundedIdentifier(input.providerUserId);
  const handle = boundedIdentifier(input.handle);
  const email = input.email && ExternalPersonEmailSchema.safeParse(input.email).success ? input.email : null;
  const displayName = input.displayName ? shorten(input.displayName, DISPLAY_NAME_MAX) : null;
  const sourceText = shorten(input.sourceText, SOURCE_TEXT_MAX);
  if ((!providerUserId && !handle && !email && !displayName) || !sourceText) return null;
  return {
    provider: input.provider,
    providerTenantId: boundedIdentifier(input.providerTenantId),
    providerUserId,
    handle,
    email,
    displayName,
    role: input.role,
    sourceText,
  };
}

function boundedIdentifier(value: string | null | undefined): string | null {
  return value && value.length <= PERSON_ID_MAX ? value : null;
}

/** Cut to the schema's length in UTF-16 units without leaving half a surrogate pair. */
function shorten(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Keep first occurrence order and distinct roles; transport formatting is not identity. */
export function deduplicateExternalPeople<T>(people: readonly T[]): T[] {
  const seen = new Set<string>();
  return people.filter((person) => {
    const row = person && typeof person === "object" ? person as Record<string, unknown> : {};
    const text = (value: unknown) => typeof value === "string" && value.length > 0 ? value : null;
    const providerId = text(row.providerUserId);
    const email = text(row.email)?.toLowerCase();
    const handle = text(row.handle);
    const identity = providerId ? ["id", providerId] : email ? ["email", email]
      : handle ? ["handle", handle] : ["evidence", row.displayName ?? null, row.sourceText ?? JSON.stringify(person)];
    const key = JSON.stringify([row.provider, row.providerTenantId, row.role, identity]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const ExternalPeopleSchema = deferredZodSchema(() => z.array(ExternalPersonSchema)
  .transform(deduplicateExternalPeople)
  .pipe(z.array(ExternalPersonSchema).max(MAX_EXTERNAL_PEOPLE)));
