// OpenSSH signatures (PROTOCOL.sshsig) with Ed25519 keys, compatible with Git's `gpg.format=ssh`.
// The private key stays in memory; callers keep it in protected storage.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';

const magic = Buffer.from('SSHSIG');
const keyType = 'ssh-ed25519';
const hashAlgorithm = 'sha512';
const armorBegin = '-----BEGIN SSH SIGNATURE-----';
const armorEnd = '-----END SSH SIGNATURE-----';
const publicKeyPattern = /^ssh-ed25519 ([A-Za-z0-9+/]{68})$/;

export type Signer = { privateKey: string; publicKey: string; fingerprint: string };

function string(value: Buffer | string) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function reader(bytes: Buffer) {
  let offset = 0;
  return {
    take(size: number) {
      if (size < 0 || offset + size > bytes.length) throw new Error('Invalid SSH signature');
      const value = bytes.subarray(offset, offset + size);
      offset += size;
      return value;
    },
    string() {
      const size = this.take(4).readUInt32BE(0);
      return this.take(size);
    },
    done() { return offset === bytes.length; },
  };
}

function rawPublicKey(key: KeyObject) {
  const x = key.export({ format: 'jwk' }).x;
  if (typeof x !== 'string') throw new Error('Invalid Ed25519 key');
  const raw = Buffer.from(x, 'base64url');
  if (raw.length !== 32) throw new Error('Invalid Ed25519 key');
  return raw;
}

const publicBlob = (raw: Buffer) => Buffer.concat([string(keyType), string(raw)]);

/** Parses an OpenSSH `ssh-ed25519 AAAA...` public key line (comment not allowed). */
export function parsePublicKey(line: string) {
  const match = publicKeyPattern.exec(line.trim());
  if (!match) throw new Error('Invalid SSH public key');
  const blob = Buffer.from(match[1], 'base64');
  const parts = reader(blob);
  if (parts.string().toString('latin1') !== keyType) throw new Error('Invalid SSH public key');
  const raw = parts.string();
  if (raw.length !== 32 || !parts.done()) throw new Error('Invalid SSH public key');
  return { blob, raw, line: `${keyType} ${match[1]}` };
}

/** OpenSSH-style fingerprint, e.g. `SHA256:abc…` (unpadded base64). */
export function fingerprint(line: string) {
  return 'SHA256:' + createHash('sha256').update(parsePublicKey(line).blob).digest('base64').replace(/=+$/, '');
}

export function generateSigner(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const line = `${keyType} ${publicBlob(rawPublicKey(publicKey)).toString('base64')}`;
  return { privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), publicKey: line, fingerprint: fingerprint(line) };
}

export function signerPublicKey(privateKey: string) {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid Ed25519 key');
  return `${keyType} ${publicBlob(rawPublicKey(createPublicKey(key))).toString('base64')}`;
}

function signedData(namespace: string, message: Uint8Array) {
  const digest = createHash(hashAlgorithm).update(message).digest();
  return Buffer.concat([magic, string(namespace), string(''), string(hashAlgorithm), string(digest)]);
}

export function signSsh(privateKey: string, message: Uint8Array, namespace = 'git') {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid Ed25519 key');
  const signature = sign(null, signedData(namespace, message), key);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const blob = Buffer.concat([magic, version, string(publicBlob(rawPublicKey(createPublicKey(key)))), string(namespace), string(''),
    string(hashAlgorithm), string(Buffer.concat([string(keyType), string(signature)]))]);
  const body = blob.toString('base64').match(/.{1,70}/g)!.join('\n');
  return `${armorBegin}\n${body}\n${armorEnd}\n`;
}

/** Verifies an armored SSH signature against the one pinned public key. Never throws for malformed input. */
export function verifySsh(armored: string, message: Uint8Array, pinnedPublicKey: string, namespace = 'git') {
  try {
    const lines = armored.split('\n');
    if (lines.at(-1) === '') lines.pop();
    if (lines[0] !== armorBegin || lines.at(-1) !== armorEnd || lines.length < 3) return false;
    const encoded = lines.slice(1, -1).join('');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
    const parts = reader(Buffer.from(encoded, 'base64'));
    if (!parts.take(6).equals(magic) || parts.take(4).readUInt32BE(0) !== 1) return false;
    const key = parts.string();
    const signedNamespace = parts.string().toString('utf8');
    parts.string();
    const algorithm = parts.string().toString('latin1');
    const signature = reader(parts.string());
    if (!parts.done()) return false;
    const pinned = parsePublicKey(pinnedPublicKey);
    if (!key.equals(pinned.blob) || signedNamespace !== namespace || algorithm !== hashAlgorithm) return false;
    if (signature.string().toString('latin1') !== keyType) return false;
    const bytes = signature.string();
    if (bytes.length !== 64 || !signature.done()) return false;
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pinned.raw.toString('base64url') }, format: 'jwk' });
    return verify(null, signedData(namespace, message), publicKey, bytes);
  } catch { return false; }
}
