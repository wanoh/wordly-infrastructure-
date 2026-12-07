'use client';

import {
  Button,
  buttonClasses,
  Countdown,
  PlanCard,
  Price,
  Sheet,
  Tile,
  ToastProvider,
  useToast,
} from '@wordplay/ui';
import { useState } from 'react';

function Toasts() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" onClick={() => toast.show('Not in word list')}>
        Info toast
      </Button>
      <Button variant="secondary" onClick={() => toast.show('Saved', { tone: 'success' })}>
        Success toast
      </Button>
      <Button
        variant="danger"
        onClick={() => toast.show('Network error, try again', { tone: 'error' })}
      >
        Error toast
      </Button>
    </div>
  );
}

/** Dev-only gallery of @wordplay/ui (sample data, nothing from the API). */
export function UiShowcase() {
  const [contrast, setContrast] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [loading, setLoading] = useState(false);
  const [target] = useState(() => new Date(Date.now() + 90_000).toISOString());
  return (
    <ToastProvider>
      <div
        data-palette={contrast ? 'contrast' : undefined}
        className="mx-auto flex max-w-md flex-col gap-6 px-4 py-8"
      >
        <h1 className="text-2xl font-bold">UI showcase</h1>

        <section className="flex flex-col gap-2">
          <h2 className="font-bold">Tiles</h2>
          <div className="grid w-64 grid-cols-5 gap-1.5 [container-type:inline-size]">
            <Tile letter="W" state="correct" />
            <Tile letter="O" state="present" />
            <Tile letter="R" state="absent" />
            <Tile letter="D" state="filled" />
            <Tile state="empty" />
          </div>
          <label className="flex min-h-touch items-center gap-3">
            <input
              type="checkbox"
              className="size-5"
              checked={contrast}
              onChange={(e) => {
                setContrast(e.target.checked);
              }}
              data-testid="palette"
            />
            Colour-blind palette
          </label>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="font-bold">Buttons</h2>
          <div className="flex flex-wrap gap-2">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button
              loading={loading}
              onClick={() => {
                setLoading(true);
                setTimeout(() => {
                  setLoading(false);
                }, 1500);
              }}
            >
              Loading
            </Button>
            <a className={buttonClasses({ variant: 'secondary' })} href="#top">
              Link
            </a>
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="font-bold">Countdown</h2>
          <p>
            Next puzzle in <Countdown target={target} label="Next puzzle in" />
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="font-bold">Toasts and sheet</h2>
          <Toasts />
          <Button
            variant="secondary"
            onClick={() => {
              setSheet(true);
            }}
            data-testid="open-sheet"
          >
            Open sheet
          </Button>
          <Sheet
            open={sheet}
            onClose={() => {
              setSheet(false);
            }}
            title="Results"
          >
            <p>Sheets hold results, share options and confirmations.</p>
            <Button
              block
              className="mt-4"
              onClick={() => {
                setSheet(false);
              }}
            >
              Done
            </Button>
          </Sheet>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="font-bold">Plans (sample text, no real prices)</h2>
          <PlanCard
            name="Explorer"
            priceMinor={0}
            features={['Daily puzzle', 'Practice']}
            badge="Current plan"
          />
          <PlanCard
            name="Sample pass"
            priceMinor={null}
            unavailableLabel="Price from the API"
            periodLabel="30-day pass, does not auto-renew"
            features={['More practice', 'Advanced stats']}
            highlighted
            action={<Button block>Choose</Button>}
          />
          <p>
            Price formatting: <Price priceMinor={12345} />
          </p>
        </section>
      </div>
    </ToastProvider>
  );
}
