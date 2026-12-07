import { describe, expect, it } from 'vitest';
import { analyse, LANDING_JS_BUDGET_BYTES, violations } from '../scripts/lib/bundle';

describe('landing bundle gate', () => {
  it('passes small, wallet-free code', () => {
    const report = analyse([{ name: 'a.js', content: 'console.log("hello")' }]);
    expect(violations(report)).toEqual([]);
  });

  it.each([
    ['window.ethereum.request({method:"eth_requestAccounts"})'],
    ['if(e.isMiniPay){}'],
    ['import("wagmi")'],
    ['tx.feeCurrency=x'],
  ])('flags wallet code: %s', (content) => {
    const problems = violations(analyse([{ name: 'w.js', content }]));
    expect(problems.join('\n')).toMatch(/wallet code in the landing bundle: w\.js/);
  });

  it('flags source map references and an over-budget total', () => {
    expect(
      violations(analyse([{ name: 'm.js', content: 'x()\n//# sourceMappingURL=m.js.map' }])),
    ).toEqual(['m.js references a source map (no public source maps, MiniPay PRD §5)']);
    const report = {
      files: [],
      totalGzipBytes: LANDING_JS_BUDGET_BYTES + 1,
      walletHits: [],
      sourceMapRefs: [],
    };
    expect(violations(report)[0]).toMatch(/over the 150\.0 KB budget/);
  });
});
