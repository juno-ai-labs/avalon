/**
 * The app's own data: each person's calendar, keyed by the participant id the
 * app gave them. A real app would read the person's calendar with the
 * person's own credentials.
 */
const nextMeetings = new Map([
  ["p_maya", "Design review at 14:00"],
  ["p_theo", "1:1 with Sam at 16:00"],
]);

/**
 * The `next_meeting` tool, run as one person. `personId` is the call's
 * `on_behalf_of`; it is null only when no person started the turn, and then
 * the call acts for no one.
 */
export function nextMeetingFor(personId: string | null): string {
  if (personId === null) return "No person to act for.";
  return nextMeetings.get(personId) ?? "Nothing on the calendar.";
}
