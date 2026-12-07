import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type messages from '../../messages/en.json';
import { PLACEHOLDER_SEGMENT } from '../lib/path-segment';
import { RouteStub } from './route-stub';

type PageKey = keyof (typeof messages)['pages'];

/** Page + metadata for a route stub, titled from `messages.pages`. */
export function stubPage(key: PageKey, options: { auth?: boolean; extra?: ReactNode } = {}) {
  async function Page() {
    const t = await getTranslations('pages');
    return (
      <RouteStub title={t(key)} auth={options.auth ?? false}>
        {options.extra}
      </RouteStub>
    );
  }
  async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations('pages');
    return { title: t(key) };
  }
  return { Page, generateMetadata };
}

/** `generateStaticParams` for a dynamic segment: one prebuilt placeholder page. */
export function placeholderParams<K extends string>(name: K): () => Record<K, string>[] {
  return () => [{ [name]: PLACEHOLDER_SEGMENT } as Record<K, string>];
}
