import { ApiError, NetworkError, SocketAckError } from '@wordplay/api-client';

/** Failures of create / join / start / leave, as the screen explains them. */
export type RoomsProblem =
  | 'limit_reached'
  | 'room_full'
  | 'room_closed'
  | 'bad_code'
  | 'too_many_codes'
  | 'unavailable'
  | 'offline'
  | 'not_ready'
  | 'already_in_room'
  | 'unknown';

/** Already in another live room: the server says which (`details.roomId`). */
export const alreadyInRoom = (err: unknown) =>
  err instanceof ApiError && err.code === 'CONFLICT' && typeof err.details?.['roomId'] === 'string';

export function roomsProblem(err: unknown): RoomsProblem {
  if (err instanceof NetworkError) return 'offline';
  if (alreadyInRoom(err)) return 'already_in_room';
  const code = err instanceof ApiError || err instanceof SocketAckError ? err.code : null;
  switch (code) {
    case 'LIMIT_REACHED':
      return 'limit_reached';
    case 'ROOM_FULL':
      return 'room_full';
    case 'ROOM_CLOSED':
      return 'room_closed';
    case 'NOT_FOUND':
    case 'VALIDATION_FAILED':
      return 'bad_code';
    case 'RATE_LIMITED':
      return 'too_many_codes';
    case 'MAINTENANCE':
      return 'unavailable';
    case 'CONFLICT':
      return 'not_ready';
    default:
      return code === null && err instanceof Error && err.message.includes('timed out')
        ? 'offline'
        : 'unknown';
  }
}
