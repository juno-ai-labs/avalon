import * as z from "zod";

/**
 * Turning a schema rejection into something a log line, an error response, or
 * an operator can still read.
 *
 * A `ZodError` knows exactly what was wrong and where. A boundary that reduces
 * it to `invalid_request` or `internal_error` throws that away, and each such
 * boundary costs a separate diagnosis of the same bug.
 * `docs/naming-a-schema-failure.md` records the rule and when to reach for
 * this.
 *
 * What crosses a boundary is a short string. So these helpers spend it on the
 * two things that locate a defect — the path and the issue code — and on
 * nothing else.
 */

/** The longest a diagnostic code may be and still read as one. */
export const DIAGNOSTIC_CODE_MAX_LENGTH = 120;

/** How many issues a description names before it stops. */
const REPORTED_ISSUES = 3;

/**
 * The whole value, when the rejection is about its shape rather than a field.
 *
 * Hyphenated so it cannot be confused with a field: a declared name is a
 * JavaScript identifier and so never contains one, and a key that did would be
 * withheld as `_key_` before it reached this comparison. A marker spelled
 * `_root_` is itself a legal object key, and the point of the marker is to say
 * that there was no key at all.
 */
const ROOT_PATH = "-root-";

/**
 * A path segment withheld because it is not a declared field name.
 *
 * `issue.path` is only schema shape when the schema declares its keys. Under
 * `z.record` the segments are keys from the rejected *value*, so a schema keyed
 * by email address, document title, or token would put that key into a log line
 * or an error response. Sanitizing and truncating it does not make it
 * non-sensitive; it makes it a recognizable value with the punctuation removed.
 *
 * Nothing on a `ZodIssue` says which kind of segment it is looking at, so the
 * shape of the segment decides: a declared property name in this tree is a
 * JavaScript identifier, and the values that matter here — addresses, titles,
 * ids, secrets — are not. That bounds the exposure rather than reasoning about
 * it, which is the trade a diagnostic should make.
 */
const WITHHELD_SEGMENT = "_key_";

/** What a declared property name looks like, and what a member's data does not. */
const DECLARED_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const OUTSIDE_CODE_SHAPE = /[^A-Za-z0-9_:.-]/gu;
const CODE_SHAPE = new RegExp(`^[A-Za-z0-9_:.-]{1,${DIAGNOSTIC_CODE_MAX_LENGTH}}$`, "u");

/**
 * One string reduced to what a code-shaped field will carry.
 *
 * Applied once to a finished message rather than to each part: a per-part
 * sanitizer is one branch away from being bypassed, and the first version of
 * this idea proved it by spelling the root path `(root)` in the one branch it
 * did not cover.
 */
export function codeShaped(text: string): string {
  return text.replace(OUTSIDE_CODE_SHAPE, "_").slice(0, DIAGNOSTIC_CODE_MAX_LENGTH);
}

/**
 * Whether a string already has the shape `codeShaped` reduces to.
 *
 * The test a boundary applies to an upstream's code before copying it into a
 * log line or a response. A string in this class carries no whitespace and no
 * punctuation beyond a separator, so it cannot be prose: not a provider's
 * sentence, not a person's content. One test rather than one per boundary, so
 * two boundaries never disagree about which separators a code may carry.
 */
export function isCodeShaped(text: string): boolean {
  return CODE_SHAPE.test(text);
}

/**
 * The failing paths and issue codes, and nothing else.
 *
 * Paths and issue codes are schema shape, not member data, so they may be
 * logged and may cross a boundary. The rejected *values* may not, and are left
 * behind. So are the names `unrecognized_keys` reports, which come from the
 * rejected object.
 */
export function describeZodIssues(error: z.ZodError): string {
  const described = error.issues.slice(0, REPORTED_ISSUES).map((issue) => {
    const path = issue.path.length === 0
      ? ROOT_PATH
      : issue.path.map(describeSegment).join(".");
    return `${path}:${issue.code}`;
  });
  return described.join(":") || "no_issues";
}

/**
 * A path, dotted, with each segment that is not a declared field name
 * withheld. For a boundary that names the field it rejected in its own
 * response field, such as `param`: the same rule as `describeZodIssues`, so a
 * record key never crosses there either.
 */
export function describeZodPath(path: readonly PropertyKey[]): string {
  return path.map(describeSegment).join(".");
}

/** An array index, a declared field name, or nothing. */
function describeSegment(segment: PropertyKey): string {
  if (typeof segment === "number") return String(segment);
  const name = String(segment);
  return DECLARED_NAME.test(name) ? name : WITHHELD_SEGMENT;
}

/**
 * A schema rejection named as a code, or `null` for anything else.
 *
 * The `null` is what lets a caller keep its own vocabulary for every other
 * failure, such as an upstream's error code, and reach for this only where it would otherwise have said
 * "something threw".
 */
export function zodDiagnosticCode(error: unknown, label: string): string | null {
  if (!(error instanceof z.ZodError)) return null;
  return codeShaped(`${label}_invalid:${describeZodIssues(error)}`);
}
