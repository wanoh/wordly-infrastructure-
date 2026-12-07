/**
 * Colour-blind palette preference (General PRD §7). A display setting only, so it lives on
 * the device (localStorage), never with game data.
 */
export const PALETTE_KEY = 'wordplay.palette';

export type Palette = 'default' | 'contrast';

/**
 * Runs inline in `<head>` before first paint, so the board never flashes the wrong colours.
 * The postbuild CSP allows it by hash. Keep it in sync with `applyPalette`.
 */
export const PALETTE_BOOT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(PALETTE_KEY)})==="contrast")document.documentElement.dataset.palette="contrast"}catch(e){}`;

export function readPalette(): Palette {
  try {
    return localStorage.getItem(PALETTE_KEY) === 'contrast' ? 'contrast' : 'default';
  } catch {
    return 'default';
  }
}

export function applyPalette(palette: Palette): void {
  const root = document.documentElement;
  if (palette === 'contrast') root.dataset['palette'] = 'contrast';
  else delete root.dataset['palette'];
}

export function savePalette(palette: Palette): void {
  try {
    if (palette === 'contrast') localStorage.setItem(PALETTE_KEY, 'contrast');
    else localStorage.removeItem(PALETTE_KEY);
  } catch {
    // Storage blocked: the choice still applies until the page reloads.
  }
  applyPalette(palette);
}
