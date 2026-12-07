/**
 * A language's own name ("Kiswahili", "Français"), so players find theirs whatever the UI
 * language. Falls back to the code if the WebView lacks `Intl.DisplayNames`.
 */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code);
    if (name === undefined || name === code) return code;
    return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return code;
  }
}
