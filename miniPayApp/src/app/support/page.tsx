import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { AppPage } from '../../components/app-page';
import { publicEnv } from '../../config/public-env';
import { legalContent, supportContacts } from '../../legal/content';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('support') };
}

const linkClasses =
  'inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4 break-all';

/** `/support` (MiniPay PRD §4): who to contact, what to send, and a safety warning. */
export default async function SupportPage() {
  const t = legalContent().support;
  const contacts = supportContacts(publicEnv());
  const title = (await getTranslations('pages'))('support');
  return (
    <AppPage>
      <div className="flex flex-col gap-5" data-testid="support">
        <h1 className="text-2xl font-bold">{title}</h1>
        <p>{t.intro}</p>

        <section
          aria-labelledby="support-contact"
          className="rounded-card bg-surface p-5 shadow-sm"
        >
          <h2 id="support-contact" className="mb-2 text-lg font-bold">
            {t.contactTitle}
          </h2>
          {contacts.length === 0 ? (
            <p className="text-ink-muted">{t.noContacts}</p>
          ) : (
            <ul className="flex flex-col" data-testid="support-contacts">
              {contacts.map((c) => (
                <li key={c.kind} className="flex flex-col">
                  <span className="text-sm text-ink-muted">{t[c.kind]}</span>
                  <a href={c.href} rel="noopener" className={linkClasses}>
                    {c.text}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p
          role="note"
          className="rounded-card border border-danger p-4 font-medium"
          data-testid="support-safety"
        >
          {t.safety}
        </p>

        <section aria-labelledby="support-include" className="flex flex-col gap-2">
          <h2 id="support-include" className="text-lg font-bold">
            {t.includeTitle}
          </h2>
          <ul className="list-disc pl-5">
            {t.include.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="support-faq" className="flex flex-col gap-3">
          <h2 id="support-faq" className="text-lg font-bold">
            {t.faqTitle}
          </h2>
          {t.faq.map((item) => (
            <div key={item.q} className="flex flex-col gap-1">
              <h3 className="font-semibold">{item.q}</h3>
              <p className="text-ink-muted">{item.a}</p>
            </div>
          ))}
        </section>

        <section aria-labelledby="support-legal" className="flex flex-col">
          <h2 id="support-legal" className="text-lg font-bold">
            {t.legalTitle}
          </h2>
          <Link href="/legal/terms" className={linkClasses}>
            {t.terms}
          </Link>
          <Link href="/legal/privacy" className={linkClasses}>
            {t.privacy}
          </Link>
        </section>
      </div>
    </AppPage>
  );
}
