'use strict';

const MINIMUM_AGE = 21;

/**
 * Parse a strict YYYY-MM-DD date string. Returns {y, m, d} or null.
 * Rejects impossible dates such as 2001-02-30.
 */
function parseDob(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d };
}

/** Whole years between a date of birth and `now` (a Date). */
function ageOn(dob, now) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  let age = y - dob.y;
  if (m < dob.m || (m === dob.m && d < dob.d)) age -= 1;
  return age;
}

/**
 * Check whether someone with the given DOB string is at least `minAge`.
 * Returns { ok, age, reason }.
 */
function checkAge(dobString, now = new Date(), minAge = MINIMUM_AGE) {
  const dob = parseDob(dobString);
  if (!dob) return { ok: false, age: null, reason: 'invalid_dob' };
  const age = ageOn(dob, now);
  if (age < 0 || age > 120) return { ok: false, age, reason: 'invalid_dob' };
  if (age < minAge) return { ok: false, age, reason: 'underage' };
  return { ok: true, age, reason: null };
}

module.exports = { MINIMUM_AGE, parseDob, ageOn, checkAge };
