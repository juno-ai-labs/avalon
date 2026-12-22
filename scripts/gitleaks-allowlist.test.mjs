import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

/**
 * Every exception in `.gitleaks.toml` is a hole in the secret-scanning gate,
 * and the gate itself runs only in the `secrets` CI job — which installs
 * Gitleaks, scans, and reports on what it finds *today*. Nothing in it can
 * notice that an exception has been widened until a real credential rides
 * through the widened one. These tests are that missing half: they read the
 * shipped configuration and check the bounds the comments beside each pattern
 * claim, because those bounds are the whole reason the exceptions are safe.
 *
 * They deliberately do not run Gitleaks — the binary exists only in that job,
 * so a test that shelled out to it would run nowhere else. The patterns are
 * matched against the same strings Gitleaks would hand them, which keeps this
 * in the ordinary `pnpm test:scripts` lane.
 *
 * The one thing to know before adding a pattern: Gitleaks compiles with Go's
 * RE2 and this file compiles with JavaScript's engine, and they are not the
 * same language. RE2 rejects backreferences and lookaround that JavaScript
 * accepts, and Go's inline flags — `(?i)` most of all, which appears throughout
 * Gitleaks' own default rules — throw in `new RegExp`. Keep allowlist patterns
 * to literals, character classes, quantifiers, and anchors, which mean the same
 * thing in both, or this file will start lying in one direction or the other.
 */

const config = readFileSync(fileURLToPath(new URL("../.gitleaks.toml", import.meta.url)), "utf8");

/**
 * The `regexes = [ … ]` array, as the literal strings Gitleaks compiles.
 *
 * Anchored on the array's own opening and closing lines rather than swept from
 * the first mention of `regexes` to the end of the file. The patterns contain
 * `[…]` character classes and this file's own prose contains the word, so a
 * looser reader would either stop inside a pattern or pull the `paths` entries
 * in — and because the callers below filter by content, it would do so
 * silently, leaving every assertion here passing over nothing.
 */
function allowlistRegexes(source) {
  const lines = source.split("\n");
  const opened = lines.findIndex((line) => /^\s*regexes\s*=\s*\[\s*$/u.test(line));
  assert.notEqual(opened, -1, "the allowlist must open a regexes array on its own line");
  const closed = lines.findIndex((line, index) => index > opened && /^\s*\]\s*$/u.test(line));
  assert.notEqual(closed, -1, "the regexes array must be closed on its own line");
  const patterns = [...lines.slice(opened + 1, closed).join("\n").matchAll(/'''(?<pattern>[\s\S]*?)'''/gu)]
    .map((match) => match.groups.pattern);
  assert.ok(patterns.length > 0, "the regexes array must not be empty");
  return patterns;
}

test("the test credential key exception admits exactly one value", () => {
  const patterns = allowlistRegexes(config).filter((pattern) => pattern.includes("AAECAw"));
  assert.equal(patterns.length, 1);
  const allowlist = new RegExp(patterns[0], "u");
  assert.match("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", allowlist);
  // Anchored at both ends: the value inside a longer secret, or one character off, is not admitted.
  assert.doesNotMatch("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8x", allowlist);
  assert.doesNotMatch("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9", allowlist);
});

test("the second test credential key exception admits exactly one value", () => {
  const patterns = allowlistRegexes(config).filter((pattern) => pattern.includes("ICEiIy"));
  assert.equal(patterns.length, 1);
  const allowlist = new RegExp(patterns[0], "u");
  assert.match("ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8", allowlist);
  assert.doesNotMatch("ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8x", allowlist);
  assert.doesNotMatch("ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj9", allowlist);
});
