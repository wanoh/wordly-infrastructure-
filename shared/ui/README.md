# @wordplay/ui

Design tokens (a Tailwind CSS v4 preset) and the shared React components for miniPayApp and
webApp. adminApp uses only the tokens.

## Set up

```css
/* app/globals.css */
@import 'tailwindcss';
@import '@wordplay/ui/theme.css'; /* tokens, animations, and @source for these components */
```

```tsx
import { Board, Keyboard, keyStates, parseFeedbackWire } from '@wordplay/ui';
```

## Components

| Component | Notes |
|---|---|
| `Board` | Fits its container in both directions (put it in a `flex-1 min-h-0` box). Each row has an aria label that spells out its feedback. `shakeKey` shakes the current row, `revealLast` flips the last evaluated row. |
| `Tile` | `empty` / `filled` / `correct` / `present` / `absent`. Feedback always has a mark as well as a colour. |
| `Keyboard` | QWERTY by default. Reads the physical keyboard too (`physical`). Key colours come from `keyStates(guesses)`. |
| `Countdown` | Shows a placeholder until hydrated, then ticks. `serverOffsetMs` corrects for the client's clock. |
| `Sheet` | Bottom sheet built on the native modal `<dialog>`: focus trap, Escape and backdrop close it. |
| `ToastProvider` / `useToast` | `role="status"` for info and success, `role="alert"` for errors. At most 3 at once. |
| `Button` / `buttonClasses` | At least 44 px tall. `loading` sets `aria-busy` and disables the button. |
| `PlanCard`, `Price` | Display only. Plans and prices come from the API, and the server decides the amount charged. |
| `VisuallyHidden` | Text for screen readers only. |

## Rules

- **Server authority:** components only display what the server sent. `parseFeedbackWire` decodes `C|P|A`; nothing here evaluates guesses.
- **No inline styles:** the app's CSP has `style-src 'self'`, and a test fails if any component renders a `style` attribute. Values that vary use pre-declared classes instead.
- **Text from the app:** user-visible text arrives through `labels` props, with English defaults (`BOARD_LABELS_EN`, `KEYBOARD_LABELS_EN`).
- **Colour-blind palette:** set `data-palette="contrast"` on `<html>` (or any ancestor).
- **Motion:** every animation is `motion-safe:`, so players who ask for reduced motion get none.
- **Build:** one file per module (no bundling), so `'use client'` stays on each client component.

## Try it

`pnpm --filter miniPayApp dev`, then open `/dev/ui` (components) and `/dev/game`
(board and keyboard at full screen; check it at 360×640). These pages are left out of
production builds.
