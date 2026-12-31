import {
  parseGwei,
  parseTransaction,
  recoverTransactionAddress,
  type Hex,
  type TransactionSerializedEIP1559,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, sign } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { createKmsClient, KmsError, type KmsClient } from '../src/infra/aws/kms.ts';
import {
  envAccount,
  kmsAccount,
  publicKeyFromSpki,
  signatureFromDer,
} from '../src/modules/blockchain/relayer-account.ts';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SPKI_PREFIX = '3056301006072a8648ce3d020106052b8104000a034200';

const derInt = (v: bigint) => {
  let h = v.toString(16);
  if (h.length % 2) h = `0${h}`;
  if (parseInt(h.slice(0, 2), 16) >= 0x80) h = `00${h}`;
  return `02${(h.length / 2).toString(16).padStart(2, '0')}${h}`;
};
const der = (r: bigint, s: bigint) => {
  const body = derInt(r) + derInt(s);
  return new Uint8Array(
    Buffer.from(`30${(body.length / 2).toString(16).padStart(2, '0')}${body}`, 'hex'),
  );
};

/** A KMS stand-in holding a real secp256k1 key; optionally answers with high-s signatures. */
function fakeKms(privateKey: Hex, options: { highS?: boolean } = {}): KmsClient {
  const account = privateKeyToAccount(privateKey);
  return {
    getPublicKey: () =>
      Promise.resolve(new Uint8Array(Buffer.from(SPKI_PREFIX + account.publicKey.slice(2), 'hex'))),
    async signDigest(_keyId, digest) {
      const sig = await sign({ hash: `0x${Buffer.from(digest).toString('hex')}`, privateKey });
      const r = BigInt(sig.r);
      const s = BigInt(sig.s);
      return der(r, options.highS === true ? N - s : s);
    },
  };
}

const tx = {
  chainId: 11142220,
  type: 'eip1559' as const,
  to: '0x00000000000000000000000000000000000000aa' as const,
  data: '0x1234' as const,
  nonce: 7,
  gas: 100_000n,
  maxFeePerGas: parseGwei('30'),
  maxPriorityFeePerGas: parseGwei('1'),
  value: 0n,
};

describe('KMS relayer account (M7-3)', () => {
  it('derives the address from the KMS public key', async () => {
    const key = generatePrivateKey();
    const account = await kmsAccount(fakeKms(key), 'alias/relayer');
    expect(account.address).toBe(privateKeyToAccount(key).address);
  });

  it.each([false, true])(
    'signs EIP-1559 transactions that recover to it (high-s: %s)',
    async (highS) => {
      const key = generatePrivateKey();
      const account = await kmsAccount(fakeKms(key, { highS }), 'alias/relayer');
      for (let nonce = 0; nonce < 4; nonce += 1) {
        const signed = (await account.signTransaction({
          ...tx,
          nonce,
        })) as TransactionSerializedEIP1559;
        expect(await recoverTransactionAddress({ serializedTransaction: signed })).toBe(
          account.address,
        );
        const parsed = parseTransaction(signed);
        expect(parsed.nonce).toBe(nonce);
        expect(BigInt(parsed.s ?? '0x0') <= N / 2n).toBe(true);
        // Same bytes as viem's own signer would produce for this key.
        expect(signed).toBe(await privateKeyToAccount(key).signTransaction({ ...tx, nonce }));
      }
    },
    // Pure-JS secp256k1 signing and recovery: slow when the whole workspace tests at once.
    30_000,
  );

  it('refuses message and typed-data signing', async () => {
    const account = await kmsAccount(fakeKms(generatePrivateKey()), 'k');
    await expect(account.signMessage({ message: 'hi' })).rejects.toThrow(/never messages/);
    const local = envAccount(generatePrivateKey());
    await expect(local.signMessage({ message: 'hi' })).rejects.toThrow(/never messages/);
    expect(await local.signTransaction(tx)).toMatch(/^0x02/);
  });

  it('rejects a key that is not secp256k1 and malformed signatures', () => {
    // A P-256 SPKI (prime256v1 OID) of the right length.
    const p256 = Buffer.from(
      `3059301306072a8648ce3d020106082a8648ce3d030107034200${'04'.padEnd(130, '1')}`,
      'hex',
    );
    expect(() => publicKeyFromSpki(new Uint8Array(p256))).toThrow(/ECC_SECG_P256K1/);
    expect(() => signatureFromDer(new Uint8Array([0x30, 0x02, 0x02, 0x00]))).toThrow();
    expect(() => signatureFromDer(der(0n, 1n))).toThrow(/invalid values/);
    expect(() => signatureFromDer(der(1n, N))).toThrow(/invalid values/);
    expect(signatureFromDer(der(5n, N - 3n))).toEqual({ r: 5n, s: 3n });
  });
});

describe('createKmsClient', () => {
  it('sends signed JSON 1.1 requests and decodes base64 fields', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = createKmsClient({
      region: 'eu-central-1',
      credentials: { accessKeyId: 'AKID', secretAccessKey: 'secret' },
      now: () => new Date('2026-12-31T10:00:00Z'),
      fetch: (url, init) => {
        calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} });
        const body = JSON.parse(init?.body as string) as Record<string, string>;
        const payload =
          body['SigningAlgorithm'] === undefined
            ? { PublicKey: Buffer.from([1, 2, 3]).toString('base64') }
            : { Signature: Buffer.from([4, 5]).toString('base64') };
        return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
      },
    });
    expect(await client.getPublicKey('alias/relayer')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await client.signDigest('alias/relayer', new Uint8Array(32).fill(9))).toEqual(
      new Uint8Array([4, 5]),
    );
    const [first, second] = calls;
    expect(first?.url).toBe('https://kms.eu-central-1.amazonaws.com/');
    const headers = second?.init.headers as Record<string, string>;
    expect(headers['x-amz-target']).toBe('TrentService.Sign');
    expect(headers['content-type']).toBe('application/x-amz-json-1.1');
    expect(headers['authorization']).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKID\/20261231\/eu-central-1\/kms\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=[0-9a-f]{64}$/,
    );
    expect(JSON.parse(second?.init.body as string)).toEqual({
      KeyId: 'alias/relayer',
      Message: Buffer.alloc(32, 9).toString('base64'),
      MessageType: 'DIGEST',
      SigningAlgorithm: 'ECDSA_SHA_256',
    });
    await expect(client.signDigest('k', new Uint8Array(31))).rejects.toThrow(RangeError);
  });

  it('surfaces AWS errors by type only', async () => {
    const client = createKmsClient({
      region: 'eu-central-1',
      credentials: { accessKeyId: 'AKID', secretAccessKey: 'secret' },
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ __type: 'com.amazonaws.kms#AccessDeniedException', message: 'arn…' }),
            { status: 400 },
          ),
        ),
    });
    const err = await client.getPublicKey('k').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KmsError);
    expect(err).toMatchObject({ type: 'AccessDeniedException', status: 400 });
    expect(String(err)).not.toContain('arn');
  });
});
