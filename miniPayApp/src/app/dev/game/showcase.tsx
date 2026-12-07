'use client';

import {
  Board,
  Keyboard,
  keyStates,
  parseFeedbackWire,
  ToastProvider,
  useToast,
  type GameKey,
} from '@wordplay/ui';
import { useState } from 'react';

/** Fixed sample rows as if the server had evaluated them (the client never evaluates). */
const SAMPLE = [
  { guess: 'CRANE', feedback: parseFeedbackWire('APAAC') },
  { guess: 'STORE', feedback: parseFeedbackWire('AAPPC') },
];

function Game() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [shake, setShake] = useState(0);
  const onKey = (key: GameKey) => {
    if (key === 'BACKSPACE') setCurrent((c) => c.slice(0, -1));
    else if (key === 'ENTER') {
      // Demo only: pretend the server answered NOT_IN_WORD_LIST.
      setShake((n) => n + 1);
      toast.show('Not in word list');
    } else setCurrent((c) => (c.length < 5 ? c + key : c));
  };
  return (
    <main className="mx-auto flex h-dvh max-w-md flex-col gap-3 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <header className="flex h-10 shrink-0 items-center justify-center font-bold">
        Game layout
      </header>
      <div className="min-h-0 flex-1" data-testid="board-area">
        <Board wordLength={5} maxAttempts={6} guesses={SAMPLE} current={current} shakeKey={shake} />
      </div>
      <p data-testid="typed" className="sr-only">
        {current}
      </p>
      <Keyboard onKey={onKey} keyStates={keyStates(SAMPLE)} className="shrink-0" />
    </main>
  );
}

/** Dev-only: board + keyboard at full screen, to check the 360×640 no-scroll layout. */
export function GameShowcase() {
  return (
    <ToastProvider>
      <Game />
    </ToastProvider>
  );
}
