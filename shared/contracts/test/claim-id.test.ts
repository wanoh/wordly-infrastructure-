import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
import { CLAIM_DOMAIN, claimIdOf } from '../src/index.js';

interface Vectors {
  domain: Hex;
  vectors: {
    description: string;
    playerRef: Hex;
    achievementId: Hex;
    periodKey: string;
    claimId: Hex;
  }[];
}
const file = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'test-vectors', 'claimId.json'), 'utf8'),
) as Vectors;

describe('claimIdOf', () => {
  it('uses the documented domain', () => {
    expect(CLAIM_DOMAIN).toBe(file.domain);
  });

  it.each(file.vectors)('matches the vector: $description', (v) => {
    expect(claimIdOf(v.playerRef, v.achievementId, BigInt(v.periodKey))).toBe(v.claimId);
  });

  it('gives distinct ids for distinct vectors', () => {
    expect(new Set(file.vectors.map((v) => v.claimId)).size).toBe(file.vectors.length);
  });

  it('refuses a periodKey outside uint64', () => {
    const [v] = file.vectors;
    if (v === undefined) throw new Error('no vectors');
    expect(() => claimIdOf(v.playerRef, v.achievementId, -1n)).toThrow(RangeError);
    expect(() => claimIdOf(v.playerRef, v.achievementId, 1n << 64n)).toThrow(RangeError);
  });
});
