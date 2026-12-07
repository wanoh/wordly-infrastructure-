import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Avatar,
  avatarInitial,
  avatarTone,
  Board,
  Button,
  Countdown,
  Keyboard,
  parseFeedbackWire,
  PlanCard,
  Price,
  Sheet,
  Tile,
  ToastProvider,
  useToast,
  VisuallyHidden,
} from '../src/index.js';

const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

const guesses = [
  { guess: 'CRANE', feedback: parseFeedbackWire('CPAAA') },
  { guess: 'CLOUD', feedback: parseFeedbackWire('CCCCC') },
];

describe('Avatar', () => {
  it('shows the first letter or number, or ? before a nickname exists', () => {
    expect(avatarInitial('zoé')).toBe('Z');
    expect(avatarInitial('  _42')).toBe('4');
    expect(avatarInitial(null)).toBe('?');
    expect(avatarInitial('__')).toBe('?');
  });

  it('keeps a stable colour per seed', () => {
    expect(avatarTone('abc123')).toBe(avatarTone('abc123'));
    const tones = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(avatarTone));
    expect(tones.size).toBeGreaterThan(1);
  });

  it('is decorative unless labelled', () => {
    expect(html(<Avatar name="Wanjiru" seed="h1" />)).toContain('aria-hidden="true"');
    const labelled = html(<Avatar name="Wanjiru" seed="h1" label="Wanjiru" />);
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="Wanjiru"');
    expect(labelled).toContain('>W</span>');
  });
});

describe('Board', () => {
  const out = html(
    <Board wordLength={5} maxAttempts={6} guesses={guesses.slice(0, 1)} current="sl" />,
  );

  it('renders maxAttempts rows of wordLength tiles', () => {
    expect(count(out, /aria-label="Guess \d of 6/gu)).toBe(6);
    expect(count(out, /data-state="/gu)).toBe(30);
  });

  it('labels each row for screen readers, including feedback in words', () => {
    expect(out).toContain(
      'aria-label="Guess 1 of 6: C correct, R in the word, wrong spot, A not in the word, N not in the word, E not in the word"',
    );
    expect(out).toContain('aria-label="Guess 2 of 6: S L"');
    expect(out).toContain('aria-label="Guess 3 of 6: empty"');
  });

  it('never shows feedback by colour alone', () => {
    expect(count(out, /data-mark="correct"/gu)).toBe(1);
    expect(count(out, /data-mark="present"/gu)).toBe(1);
    expect(count(out, /data-state="filled"/gu)).toBe(2);
  });

  it('has no current row once all attempts are used', () => {
    const full = html(
      <Board
        wordLength={4}
        maxAttempts={4}
        guesses={Array(4).fill({ guess: 'ABCD', feedback: parseFeedbackWire('AAAA') })}
        current="X"
      />,
    );
    expect(full).not.toContain('>X<');
  });

  it('accepts translated labels', () => {
    const fr = html(
      <Board
        wordLength={5}
        maxAttempts={6}
        guesses={[]}
        labels={{
          board: 'Plateau',
          row: 'Essai {n}/{total}',
          empty: 'vide',
          states: { correct: 'bien placé', present: 'mal placé', absent: 'absent' },
        }}
      />,
    );
    expect(fr).toContain('aria-label="Plateau"');
    expect(fr).toContain('aria-label="Essai 1/6: vide"');
  });

  it('refuses unsupported sizes', () => {
    expect(() => html(<Board wordLength={9} maxAttempts={6} guesses={[]} />)).toThrow(RangeError);
  });
});

describe('Keyboard', () => {
  const out = html(
    <Keyboard onKey={() => undefined} keyStates={{ C: 'correct', R: 'present', A: 'absent' }} />,
  );

  it('renders the QWERTY layout with Enter and Backspace', () => {
    expect(count(out, /<button/gu)).toBe(28);
    expect(out).toContain('aria-label="Enter"');
    expect(out).toContain('aria-label="Delete letter"');
  });

  it('announces and marks evaluated letters', () => {
    expect(out).toContain('aria-label="C, correct"');
    expect(out).toContain('aria-label="R, in the word, wrong spot"');
    expect(out).toContain('aria-label="A, not in the word"');
    expect(out).toMatch(/data-key="Q" data-state="unknown"/u);
  });

  it('disables every key', () => {
    const disabled = html(<Keyboard onKey={() => undefined} disabled />);
    expect(count(disabled, /disabled=""/gu)).toBe(28);
  });
});

describe('Button', () => {
  it('is a 44 px button that defaults to type=button', () => {
    const out = html(<Button>Play</Button>);
    expect(out).toContain('type="button"');
    expect(out).toContain('min-h-touch');
  });
  it('loading disables it and sets aria-busy', () => {
    const out = html(<Button loading>Pay</Button>);
    expect(out).toContain('disabled=""');
    expect(out).toContain('aria-busy="true"');
  });
});

describe('Price and PlanCard', () => {
  it('shows formatted, free and unavailable prices', () => {
    expect(html(<Price priceMinor={499} />)).toBe('<data value="499">$4.99</data>');
    expect(html(<Price priceMinor={0} freeLabel="Gratuit" />)).toBe('<span>Gratuit</span>');
    expect(html(<Price priceMinor={null} unavailableLabel="Soon" />)).toBe('<span>Soon</span>');
  });
  it('renders a plan from data', () => {
    const out = html(
      <PlanCard
        name="Plus"
        priceMinor={299}
        periodLabel="30-day pass, does not auto-renew"
        features={['Unlimited practice', 'Advanced stats']}
        badge="Current plan"
        highlighted
        action={<Button>Renew</Button>}
      />,
    );
    expect(out).toContain('aria-label="Plus"');
    expect(out).toContain('$2.99');
    expect(out).toContain('30-day pass, does not auto-renew');
    expect(count(out, /<li/gu)).toBe(2);
    expect(out).toContain('Current plan');
    expect(out).toContain('Renew');
  });
});

describe('client components on the server', () => {
  it('Countdown renders a placeholder until hydrated (no clock in prebuilt HTML)', () => {
    const out = html(<Countdown target="2026-12-08T00:00:00Z" label="Next puzzle in" />);
    expect(out).toContain('role="timer"');
    expect(out).toContain('aria-label="Next puzzle in"');
    expect(out).toContain('–:––');
    expect(out).not.toContain('dateTime');
  });

  it('Sheet is a closed, labelled dialog', () => {
    const out = html(
      <Sheet open={false} onClose={() => undefined} title="Results">
        <p>body</p>
      </Sheet>,
    );
    expect(out).toMatch(/<dialog aria-labelledby="([^"]+)"/u);
    expect(out).not.toContain(' open=""');
    const id = /aria-labelledby="([^"]+)"/u.exec(out)?.[1];
    expect(out).toContain(`<h2 id="${String(id)}"`);
    expect(out).toContain('aria-label="Close"');
  });

  it('ToastProvider always renders both live regions; useToast needs the provider', () => {
    const out = html(
      <ToastProvider>
        <p>app</p>
      </ToastProvider>,
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain('role="status"');
    function Orphan() {
      useToast();
      return null;
    }
    expect(() => html(<Orphan />)).toThrow(/ToastProvider/);
  });
});

describe('CSP compatibility', () => {
  it('no component renders a style attribute (style-src has no unsafe-inline)', () => {
    const all = html(
      <ToastProvider>
        <Board
          wordLength={5}
          maxAttempts={6}
          guesses={guesses}
          current=""
          revealLast
          shakeKey={1}
        />
        <Keyboard onKey={() => undefined} />
        <Tile letter="A" state="present" reveal index={3} pop />
        <Countdown target="2026-12-08T00:00:00Z" label="x" />
        <Sheet open={false} onClose={() => undefined} title="t">
          <PlanCard name="p" priceMinor={1} features={['f']} />
        </Sheet>
        <Button loading>b</Button>
        <VisuallyHidden>hidden</VisuallyHidden>
        <Avatar name="a" seed="s" size="lg" />
      </ToastProvider>,
    );
    expect(all).not.toMatch(/\sstyle="/u);
  });
});
