import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@wordplay/schemas';

/**
 * Room invites (General PRD §7.3: "invite link (128-bit token) and short code"). The link is
 * the app's own `/join/<token>` page. `NEXT_PUBLIC_INVITE_URL_TEMPLATE` (config, rule 7) can
 * wrap it, e.g. in a MiniPay deeplink, with `{url}` standing for the encoded link.
 */
export const INVITE_URL_PLACEHOLDER = '{url}';

export function inviteUrl(appOrigin: string, inviteToken: string, template?: string): string {
  const link = `${appOrigin}/join/${encodeURIComponent(inviteToken)}`;
  if (template === undefined || template === '') return link;
  return template.replace(INVITE_URL_PLACEHOLDER, encodeURIComponent(link));
}

/** Room codes are typed by people: upper-case, without spaces or dashes. */
export function normalizeRoomCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/gu, '');
}

/** Whether `code` can be a room code (the server's alphabet and length). */
export function isRoomCode(code: string): boolean {
  return (
    code.length === ROOM_CODE_LENGTH &&
    Array.from(code).every((c) => ROOM_CODE_ALPHABET.includes(c))
  );
}
