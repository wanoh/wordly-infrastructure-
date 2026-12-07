/**
 * Nickname blocklist (Backend PRD §5.2, LOOPHOLES L17). Matching runs on the confusable
 * skeleton, so look-alikes and separators do not evade it.
 *
 * - `anywhere`: blocked as a substring of the whole compacted nickname. Long or
 *   unambiguous terms only, since substrings of short terms hit real names
 *   ("Marcelo" contains "celo", "badminton" contains "admin").
 * - `wholeWord`: blocked only as a separate word (split on spaces, `_ . -`, camelCase
 *   and leading/trailing digits): "Celo Team", "CeloTeam", "admin123", but not "Marcelo".
 *
 * Seed list only: the PO owns the full, multilingual list (target markets: en, fr, pt, sw),
 * which moves to admin-managed data with the moderation tools (M9).
 */
export const NICKNAME_BLOCKLIST = {
  anywhere: [
    // Brand / staff impersonation (PRD §5.2)
    'minipay',
    'support',
    'official',
    'wordplay',
    'moderator',
    'helpdesk',
    'customercare',
    // Slurs and hate terms (seed; extend with the PO list)
    'nigger',
    'nigga',
    'faggot',
    'hitler',
  ],
  // Short terms that are substrings of real names/words ("Nazir", "spice", "Marcelo").
  wholeWord: [
    'opera',
    'celo',
    'admin',
    'staff',
    'mod',
    'nazi',
    'spic',
    'kike',
    'chink',
    'retard',
    'tranny',
  ],
} as const;
