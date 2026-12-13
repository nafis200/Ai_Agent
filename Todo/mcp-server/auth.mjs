#!/usr/bin/env node
// The fixed bearer key that guards the MCP endpoint.
//
// There is one key and one server. It is a door code, not a user account:
// everyone who has it has the same read-only view of the same list.

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Compares two strings in constant time.
 *
 * `timingSafeEqual` throws when the two buffers have different lengths, so the
 * lengths have to be compared first — which leaks the *length* of the expected
 * key through the early return. Hashing both sides first removes the leak
 * entirely: the digests are always the same length, so the comparison is
 * unconditional and constant-time.
 */
function safeEqual(a, b) {
  const digest = (value) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Checks the `Authorization: Bearer <key>` header.
 *
 * The comparison is constant-time so that a wrong key cannot be found one
 * character at a time by measuring how long the rejection takes.
 *
 * The caller must not say *which* part was wrong — missing header vs wrong key
 * vs wrong scheme — because that would be an oracle for an attacker.
 */
export function isAuthorized(headerValue, expectedKey) {
  if (typeof headerValue !== "string") return false;

  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match) return false;

  return safeEqual(match[1].trim(), expectedKey);
}
