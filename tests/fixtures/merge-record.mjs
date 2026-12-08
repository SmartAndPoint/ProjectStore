// projectstore — test fixture: merge record lines ("A done story's merge
// record…", alias `merge-record`, contract 1). One table for the recogniser's
// own test (tests/status-log.test.mjs) and for doctor's `merge-record` check
// (tests/predicates.test.mjs), so the two cannot drift.

import { headingLineRe } from "../../scripts/lib.mjs";

export const RECORD_URL = "https://github.com/acme/app/pull/7";
export const RECORD_SHA = "0123456789abcdef0123456789abcdef01234567";
export const RECORD_AT = "2026-12-08T09:00:00.000Z";

// [name, line, form]: one line of each form, and follow's line without a
// merge commit.
export const RECORD_LINES = Object.freeze([
  ["merged", `Merged: ${RECORD_URL} at ${RECORD_SHA}, ${RECORD_AT}.`, "merged"],
  ["merged with no merge commit", `Merged: ${RECORD_URL}, ${RECORD_AT}.`, "merged"],
  ["found", `Found on origin/main as of ${RECORD_SHA}, ${RECORD_AT}.`, "found"],
  ["vault-only", "No merge record: vault-only change", "reason"],
]);

// [why, line]: lines that read almost as a record, and are none.
export const NOT_RECORD_LINES = Object.freeze([
  ["a list marker", `- Merged: ${RECORD_URL}, ${RECORD_AT}.`],
  ["an instant the stamp reader does not read", `Merged: ${RECORD_URL} at ${RECORD_SHA}, yesterday.`],
  ["a sha of 6 hex digits", `Merged: ${RECORD_URL} at 012345, ${RECORD_AT}.`],
  ["a sha of 41 hex digits", `Merged: ${RECORD_URL} at ${RECORD_SHA}0, ${RECORD_AT}.`],
  ["no reason", "No merge record:"],
  ["a blank reason", "No merge record:   "],
]);

// The text with `lines` right under the heading of section `id` (any bundled
// language), before whatever the section held.
export function underHeading(text, id, lines) {
  const m = text.match(headingLineRe(id));
  if (!m) throw new Error(`no section ${id}`);
  const at = m.index + m[0].trimEnd().length;
  return `${text.slice(0, at)}\n\n${lines.join("\n")}\n${text.slice(at)}`;
}
