import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { AppPage } from '../components/app-page';
import { publicEnv } from '../config/public-env';
import { isDraft, legalContent, withOperator, type LegalDocumentKey } from './content';

/** Terms or Privacy as a static page: public, no sign-in, no client JS of its own. */
export function legalPage(key: LegalDocumentKey) {
  async function generateMetadata(): Promise<Metadata> {
    return { title: (await getTranslations('pages'))(key) };
  }

  async function Page() {
    const content = legalContent();
    const doc = content[key];
    const meta = content.meta;
    const operator = publicEnv().NEXT_PUBLIC_OPERATOR_NAME;
    const title = (await getTranslations('pages'))(key);
    const updated = new Intl.DateTimeFormat(await getLocale(), {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${doc.updated}T00:00:00Z`));
    return (
      <AppPage>
        <article className="flex flex-col gap-4" data-testid={`legal-${key}`}>
          <header className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold">{title}</h1>
            <p className="text-sm text-ink-muted" data-testid="legal-version">
              {meta.version.replace('{version}', doc.version).replace('{date}', updated)}
            </p>
          </header>
          {isDraft(doc.version) && (
            <p
              role="note"
              className="rounded-card border border-line bg-surface p-4 text-sm"
              data-testid="legal-draft"
            >
              {meta.draft}
            </p>
          )}
          <p>{withOperator(doc.intro, operator)}</p>
          <nav aria-label={meta.contents} className="rounded-card bg-surface p-4 shadow-sm">
            <h2 className="mb-1 font-bold">{meta.contents}</h2>
            <ol className="flex flex-col">
              {doc.sections.map((s, i) => (
                <li key={s.heading}>
                  <a
                    href={`#s${String(i + 1)}`}
                    className="inline-flex min-h-touch items-center text-brand underline underline-offset-4"
                  >
                    {s.heading}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          {doc.sections.map((s, i) => (
            <section
              key={s.heading}
              id={`s${String(i + 1)}`}
              aria-labelledby={`s${String(i + 1)}-h`}
              className="flex scroll-mt-4 flex-col gap-2"
            >
              <h2 id={`s${String(i + 1)}-h`} className="text-lg font-bold">
                {s.heading}
              </h2>
              {s.body.map((p) => (
                <p key={p}>{withOperator(p, operator)}</p>
              ))}
            </section>
          ))}
        </article>
      </AppPage>
    );
  }

  return { Page, generateMetadata };
}
