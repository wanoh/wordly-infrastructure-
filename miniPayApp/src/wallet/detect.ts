/** The slice of `window` detection needs (testable without a browser). */
export interface InjectedHost {
  ethereum?: unknown;
}

/**
 * MiniPay PRD §1.4: an injected provider means a wallet; `isMiniPay` only tells which one,
 * for UX. It is never a security signal (the backend never trusts the client).
 */
export function detectEnvironment(host: InjectedHost): 'minipay' | 'injected-other' | 'none' {
  const provider = host.ethereum;
  if (provider === undefined || provider === null || typeof provider !== 'object') return 'none';
  return (provider as { isMiniPay?: unknown }).isMiniPay === true ? 'minipay' : 'injected-other';
}
