import type { ConsentsView, RecordableConsentKind } from '@wordplay/schemas';

/** Required before playing (General PRD §6.2 step 4). Analytics consent is optional. */
export const REQUIRED_CONSENTS = [
  'terms',
  'privacy',
] as const satisfies readonly RecordableConsentKind[];

/** Required documents whose current version the player has not accepted yet. */
export function missingConsents(view: ConsentsView): RecordableConsentKind[] {
  return REQUIRED_CONSENTS.filter(
    (kind) => !view.granted.some((g) => g.kind === kind && g.version === view.current[kind]),
  );
}
