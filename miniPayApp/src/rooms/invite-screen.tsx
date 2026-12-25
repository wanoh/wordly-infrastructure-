'use client';

import { buttonClasses, useHydrated } from '@wordplay/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type messages from '../../messages/en.json';
import { api } from '../api/client';
import { segmentAt } from '../lib/path-segment';
import { normalizeRoomCode } from './invite';
import { roomsProblem, type RoomsProblem } from './problems';

export type InviteLabels = (typeof messages)['invite'] & {
  problems: (typeof messages)['rooms']['problems'];
};

/**
 * `/r/[code]` and `/join/[token]` (MiniPay PRD §4): join the room, then the lobby. The
 * value is read from the real URL after hydration (static export, path-segment.ts).
 */
export function InviteScreen({ kind, labels }: { kind: 'code' | 'token'; labels: InviteLabels }) {
  const pathname = usePathname();
  const hydrated = useHydrated();
  const router = useRouter();
  const value = hydrated ? segmentAt(pathname, 1) : null;
  const [problem, setProblem] = useState<RoomsProblem | 'missing' | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!hydrated || started.current) return;
    started.current = true;
    if (value === null) {
      setProblem('missing');
      return;
    }
    const body = kind === 'code' ? { code: normalizeRoomCode(value) } : { inviteToken: value };
    api()
      .joinRoom({ body })
      .then(() => {
        router.replace('/rooms');
      })
      .catch((err: unknown) => {
        setProblem(roomsProblem(err));
      });
  }, [hydrated, value, kind, router]);

  return (
    <div className="flex flex-col gap-4">
      {problem === null ? (
        <p role="status" className="text-ink-muted" data-testid="invite-joining">
          {labels.joining}
        </p>
      ) : (
        <p role="alert" data-testid="invite-problem">
          {problem === 'missing' ? labels.missing : labels.problems[problem]}
        </p>
      )}
      {problem !== null && (
        <Link href="/rooms" className={buttonClasses({ variant: 'primary' })}>
          {labels.toRooms}
        </Link>
      )}
    </div>
  );
}
