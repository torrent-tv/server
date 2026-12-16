import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

const KEY_ID_PREFIX = "k1-";
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const NONCE_BYTES = 32;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * A fresh challenge for one tunnel connection.
 *
 * @returns {string} 32 random bytes, base64url.
 */
export function makeNonce() {
  return randomBytes(NONCE_BYTES).toString("base64url");
}

/**
 * The text a proxy signs: the wire contract shared with the proxy.
 *
 * @param {string} nonce
 * @param {string} host The server's public host from `SERVER_PUBLIC_HOST`, lower case, in `URL.host` form (with port when not default).
 * @returns {string}
 */
export function proofText(nonce, host) {
  return `torrent-tv proxy tunnel v1\n${nonce}\n${host}`;
}

/**
 * Decode a base64url string of an exact length, or null.
 *
 * @param {unknown} value
 * @param {number} length
 * @returns {Buffer | null}
 */
function decodeExact(value, length) {
  if (typeof value !== "string" || !BASE64URL.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length ? bytes : null;
}

/**
 * The proxy id of a public key.
 *
 * @param {unknown} publicKeyBase64url Raw 32-byte Ed25519 key, base64url.
 * @returns {string | null} `k1-` plus the hex SHA-256 of the key, or null for a bad key.
 */
export function idOfPublicKey(publicKeyBase64url) {
  const raw = decodeExact(publicKeyBase64url, PUBLIC_KEY_BYTES);
  if (!raw) return null;
  return `${KEY_ID_PREFIX}${createHash("sha256").update(raw).digest("hex")}`;
}

/**
 * Whether an id names a key (and so needs a proof).
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isKeyId(id) {
  return id.startsWith(KEY_ID_PREFIX);
}

/**
 * Why a proof fails, as a class that is safe to log, or null when it holds.
 *
 * @param {{ proxyId: string, publicKey: unknown, signature: unknown, nonce: string, host: string }} proof
 * @returns {"bad-shape" | "id-mismatch" | "bad-signature" | null}
 */
export function proofFailure({ proxyId, publicKey, signature, nonce, host }) {
  if (typeof host !== "string" || host.length === 0) return "bad-shape";
  if (decodeExact(signature, SIGNATURE_BYTES) === null) return "bad-shape";
  const id = idOfPublicKey(publicKey);
  if (id === null) return "bad-shape";
  if (id !== proxyId) return "id-mismatch";
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
    const ok = verify(null, Buffer.from(proofText(nonce, host)), key, Buffer.from(/** @type {string} */ (signature), "base64url"));
    return ok ? null : "bad-signature";
  } catch {
    // silent-ok: a key or signature that node:crypto rejects is a failed proof.
    return "bad-signature";
  }
}

/**
 * @param {{ proxyId: string, publicKey: unknown, signature: unknown, nonce: string, host: string }} proof
 * @returns {boolean}
 */
export function verifyProof(proof) {
  return proofFailure(proof) === null;
}
