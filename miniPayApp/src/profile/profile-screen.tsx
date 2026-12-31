'use client';

import { ApiError } from '@wordplay/api-client';
import { Avatar, Button, buttonClasses, fill } from '@wordplay/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import type messages from '../../messages/en.json';
import { AchievementsSection } from '../achievements/achievements-section';
import type { AchievementsLabels } from '../achievements/model';
import { usePlayer, useProfile } from '../data/profile';
import { segmentAt } from '../lib/path-segment';

type ProfileLabels = (typeof messages)['profile'];

export interface ProfileScreenLabels {
  title: string;
  profile: ProfileLabels;
  /** Own profile only. */
  achievements?: AchievementsLabels;
}

function Card({
  handle,
  nickname,
  bio,
  isPublic,
  labels,
  children,
}: {
  handle: string;
  nickname: string | null;
  bio: string | null | undefined;
  isPublic: boolean;
  labels: ProfileLabels;
  children?: ReactNode;
}) {
  return (
    <article className="flex flex-col items-center gap-3 rounded-card bg-surface p-6 text-center shadow-sm">
      <Avatar name={nickname ?? handle} seed={handle} size="lg" />
      <h1 className="text-2xl font-bold break-words" data-testid="profile-nickname">
        {nickname ?? handle}
      </h1>
      <p className="font-mono text-sm text-ink-muted">{fill(labels.playerId, { handle })}</p>
      <p className="rounded-full border border-line px-3 py-1 text-sm">
        {isPublic ? labels.public : labels.private}
      </p>
      {bio !== undefined && (
        <p className="whitespace-pre-line text-ink-muted">{bio ?? labels.noBio}</p>
      )}
      {children}
    </article>
  );
}

function Failure({
  message,
  retryLabel,
  retry,
}: {
  message: string;
  retryLabel?: string;
  retry?: () => void;
}) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 py-8">
      <p>{message}</p>
      {retry && retryLabel && (
        <Button variant="secondary" onClick={retry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

/** `/profile`: the player's own profile (General PRD §6.6) and achievements (§13). */
export function OwnProfileScreen({
  labels,
  locale,
}: {
  labels: ProfileScreenLabels;
  locale: string;
}) {
  const profile = useProfile();
  const t = labels.profile;
  if (profile.isError) {
    return (
      <Failure
        message={t.loadError}
        retryLabel={t.retry}
        retry={() => {
          void profile.refetch();
        }}
      />
    );
  }
  if (!profile.data)
    return (
      <p role="status" className="py-8 text-ink-muted">
        {t.loading}
      </p>
    );
  const p = profile.data;
  return (
    <div className="flex flex-col gap-8">
      <Card
        handle={p.handle}
        nickname={p.nickname}
        bio={p.bio}
        isPublic={p.visibility === 'public'}
        labels={t}
      >
        <Link
          href="/settings"
          className={buttonClasses({ variant: 'secondary', className: 'mt-2' })}
        >
          {t.edit}
        </Link>
      </Card>
      {labels.achievements && <AchievementsSection labels={labels.achievements} locale={locale} />}
    </div>
  );
}

/** `/profile/[handle]`: another player's profile; private profiles show less (M2-3). */
export function PublicProfileScreen({ labels }: { labels: ProfileScreenLabels }) {
  const handle = segmentAt(usePathname(), 1) ?? undefined;
  const player = usePlayer(handle);
  const own = useProfile();
  const t = labels.profile;
  if (handle === undefined) return <Failure message={t.notFound} />;
  if (player.isError) {
    const missing = player.error instanceof ApiError && player.error.status === 404;
    return missing ? (
      <Failure message={t.notFound} />
    ) : (
      <Failure
        message={t.loadError}
        retryLabel={t.retry}
        retry={() => {
          void player.refetch();
        }}
      />
    );
  }
  if (!player.data)
    return (
      <p role="status" className="py-8 text-ink-muted">
        {t.loading}
      </p>
    );
  const p = player.data;
  return (
    <Card
      handle={p.handle}
      nickname={p.nickname}
      bio={p.bio}
      isPublic={p.visibility === 'public'}
      labels={t}
    >
      {own.data?.handle === p.handle && (
        <Link
          href="/profile"
          className="inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
        >
          {t.yours}
        </Link>
      )}
    </Card>
  );
}
