import { signV4, type AwsCredentials } from './sigv4.ts';

/** The two AWS KMS calls the relayer needs (DECISIONS_LOG M1-9: `kms:Sign`, `kms:GetPublicKey`). */
export interface KmsClient {
  /** DER-encoded SubjectPublicKeyInfo of the key. */
  getPublicKey(keyId: string): Promise<Uint8Array>;
  /** DER-encoded ECDSA signature (X9.62) of a 32-byte digest, `ECDSA_SHA_256`, `DIGEST`. */
  signDigest(keyId: string, digest: Uint8Array): Promise<Uint8Array>;
}

/** A KMS error, by AWS error type only (messages may echo request data). */
export class KmsError extends Error {
  readonly type: string;
  readonly status: number;
  constructor(type: string, status: number) {
    super(`KMS ${type} (HTTP ${String(status)})`);
    this.name = 'KmsError';
    this.type = type;
    this.status = status;
  }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (value: unknown) => {
  if (typeof value !== 'string') throw new KmsError('InvalidResponse', 200);
  return new Uint8Array(Buffer.from(value, 'base64'));
};

/**
 * KMS JSON 1.1 API over `fetch`, signed with SigV4 (no AWS SDK: decided 2026-12-31).
 * docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html and API_GetPublicKey.html,
 * checked 2026-12-31.
 */
export function createKmsClient(options: {
  region: string;
  credentials: AwsCredentials;
  /** Override for tests or a VPC endpoint. */
  endpoint?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}): KmsClient {
  const endpoint = new URL(options.endpoint ?? `https://kms.${options.region}.amazonaws.com/`);
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());

  async function call(action: 'Sign' | 'GetPublicKey', payload: object): Promise<unknown> {
    const body = JSON.stringify(payload);
    const headers = signV4({
      method: 'POST',
      host: endpoint.host,
      path: endpoint.pathname,
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `TrentService.${action}`,
      },
      body,
      region: options.region,
      service: 'kms',
      credentials: options.credentials,
      now: now(),
    });
    delete headers['host']; // fetch sets it
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const type =
        typeof json['__type'] === 'string' ? (json['__type'].split('#').pop() ?? '') : '';
      throw new KmsError(type || 'UnknownError', res.status);
    }
    return json;
  }

  return {
    async getPublicKey(keyId) {
      const res = (await call('GetPublicKey', { KeyId: keyId })) as Record<string, unknown>;
      return fromB64(res['PublicKey']);
    },
    async signDigest(keyId, digest) {
      if (digest.length !== 32) throw new RangeError('digest must be 32 bytes');
      const res = (await call('Sign', {
        KeyId: keyId,
        Message: b64(digest),
        MessageType: 'DIGEST',
        SigningAlgorithm: 'ECDSA_SHA_256',
      })) as Record<string, unknown>;
      return fromB64(res['Signature']);
    },
  };
}
