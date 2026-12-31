import {
  keccak256,
  recoverAddress,
  serializeSignature,
  serializeTransaction,
  toHex,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem';
import { privateKeyToAccount, publicKeyToAddress, toAccount } from 'viem/accounts';
import type { KmsClient } from '../../infra/aws/kms.ts';

/** secp256k1 group order. */
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** DER SubjectPublicKeyInfo prefix of an uncompressed secp256k1 key (id-ecPublicKey, secp256k1). */
const SPKI_SECP256K1_PREFIX = '3056301006072a8648ce3d020106052b8104000a034200';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** Uncompressed public key (`0x04…`, 65 bytes) from a KMS secp256k1 SPKI. */
export function publicKeyFromSpki(spki: Uint8Array): Hex {
  const value = hex(spki);
  if (!value.startsWith(SPKI_SECP256K1_PREFIX) || spki.length !== 88) {
    throw new Error('KMS key is not secp256k1 (KeySpec ECC_SECG_P256K1)');
  }
  return `0x${value.slice(SPKI_SECP256K1_PREFIX.length)}`;
}

/** `(r, s)` from a DER ECDSA signature (SEQUENCE of two INTEGERs), s normalised low. */
export function signatureFromDer(der: Uint8Array): { r: bigint; s: bigint } {
  let i = 0;
  const byte = () => {
    const b = der[i];
    if (b === undefined) throw new Error('truncated DER signature');
    i += 1;
    return b;
  };
  const integer = () => {
    if (byte() !== 0x02) throw new Error('DER signature: INTEGER expected');
    const len = byte();
    if (len === 0 || len > 33) throw new Error('DER signature: bad INTEGER length');
    const start = i;
    i += len;
    if (i > der.length) throw new Error('truncated DER signature');
    return BigInt(`0x${hex(der.subarray(start, i))}`);
  };
  if (byte() !== 0x30) throw new Error('DER signature: SEQUENCE expected');
  const len = byte();
  if (len !== der.length - 2) throw new Error('DER signature: bad length');
  const r = integer();
  const s = integer();
  if (i !== der.length || r === 0n || s === 0n || r >= N || s >= N) {
    throw new Error('DER signature: invalid values');
  }
  // EIP-2: Ethereum accepts only s ≤ n/2.
  return { r, s: s > N / 2n ? N - s : s };
}

const refuse = () =>
  Promise.reject(new Error('the relayer signs transactions only, never messages'));

/**
 * viem account whose key never leaves AWS KMS (Backend PRD §13). Signs transactions
 * only: message and typed-data signing are refused (the relayer has no use for them).
 */
export async function kmsAccount(kms: KmsClient, keyId: string): Promise<LocalAccount> {
  const publicKey = publicKeyFromSpki(await kms.getPublicKey(keyId));
  const address = publicKeyToAddress(publicKey);
  return toAccount({
    address,
    signMessage: refuse,
    signTypedData: refuse,
    async signTransaction(transaction, options) {
      const serializer = options?.serializer ?? serializeTransaction;
      const hash = keccak256(await serializer(transaction));
      const { r, s } = signatureFromDer(
        await kms.signDigest(keyId, Buffer.from(hash.slice(2), 'hex')),
      );
      for (const yParity of [0, 1] as const) {
        const signature = { r: toHex(r, { size: 32 }), s: toHex(s, { size: 32 }), yParity };
        const signer = await recoverAddress({ hash, signature: serializeSignature(signature) });
        if (signer.toLowerCase() === address.toLowerCase()) {
          return serializer(transaction, signature);
        }
      }
      throw new Error('KMS signature does not recover to the relayer address');
    },
  });
}

/** Local-dev account from an env private key; refuses message signing like the KMS one. */
export function envAccount(privateKey: Hex): LocalAccount {
  const account = privateKeyToAccount(privateKey);
  return { ...account, signMessage: refuse, signTypedData: refuse };
}

export type { Address };
