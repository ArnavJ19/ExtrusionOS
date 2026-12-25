// FS-127: Web Push (server only) without a third-party package: VAPID (RFC 8292) signing with ES256 and message
// encryption with aes128gcm (RFC 8291 / RFC 8188) using Node's crypto. Configured by:
//   VAPID_PUBLIC_KEY   base64url, 65-byte uncompressed P-256 point (also shown to browsers to subscribe)
//   VAPID_PRIVATE_KEY  base64url, 32-byte private scalar
//   VAPID_SUBJECT      mailto: or https: contact for the push services
// `node --experimental-strip-types -e "import('./lib/communications/web-push.ts').then(m=>console.log(m.generateVapidKeys()))"` prints a new pair.
import { createCipheriv, createDecipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";

export type PushSubscription = { endpoint: string; p256dh: string; auth: string; lang?: string };
export type VapidKeys = { publicKey: string; privateKey: string; subject: string };
export type PushResult = { ok: boolean; status: number; gone: boolean; error?: string };

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const unb64u = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));

export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim(), privateKey = env.VAPID_PRIVATE_KEY?.trim(), subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  if (unb64u(publicKey).length !== 65 || unb64u(privateKey).length !== 32) return null;
  return { publicKey, privateKey, subject };
}

export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as { d: string };
  const pub = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")])), privateKey: jwk.d };
}

/** The VAPID Authorization header for one push service origin, valid for 12 hours. */
export function vapidHeader(endpoint: string, keys: VapidKeys, now = Date.now()) {
  const audience = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const pub = unb64u(keys.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) => new Uint8Array(hkdfSync("sha256", ikm, salt, info, length));
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const text = (value: string) => new TextEncoder().encode(value);

/** aes128gcm body for one subscription (RFC 8291): salt | record size | key id length | sender public key | ciphertext. */
export function encryptPayload(subscription: Pick<PushSubscription, "p256dh" | "auth">, payload: Uint8Array, salt = new Uint8Array(randomBytes(16)), sender?: ReturnType<typeof createECDH>) {
  if (!sender) { sender = createECDH("prime256v1"); sender.generateKeys(); }
  const uaPublic = unb64u(subscription.p256dh), authSecret = unb64u(subscription.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error("Invalid push subscription keys");
  const asPublic = new Uint8Array(sender.getPublicKey());
  const shared = new Uint8Array(sender.computeSecret(uaPublic));
  const ikm = hkdf(authSecret, shared, concat(text("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = hkdf(salt, ikm, text("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, text("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = concat(new Uint8Array(cipher.update(concat(payload, new Uint8Array([2])))), new Uint8Array(cipher.final()), new Uint8Array(cipher.getAuthTag()));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0); new DataView(header.buffer).setUint32(16, 4096); header[20] = asPublic.length; header.set(asPublic, 21);
  return concat(header, body);
}

/** Decrypts an aes128gcm push body with the browser's keys (what the browser does; used by tests). */
export function decryptPayload(body: Uint8Array, uaPrivate: ReturnType<typeof createECDH>, authSecretB64: string) {
  const salt = body.subarray(0, 16), idLength = body[20], asPublic = body.subarray(21, 21 + idLength), cipherText = body.subarray(21 + idLength);
  const uaPublic = new Uint8Array(uaPrivate.getPublicKey());
  const shared = new Uint8Array(uaPrivate.computeSecret(asPublic));
  const ikm = hkdf(unb64u(authSecretB64), shared, concat(text("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = hkdf(salt, ikm, text("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, text("Content-Encoding: nonce\0"), 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(cipherText.subarray(cipherText.length - 16));
  const plain = concat(new Uint8Array(decipher.update(cipherText.subarray(0, cipherText.length - 16))), new Uint8Array(decipher.final()));
  return plain.subarray(0, plain.lastIndexOf(2));
}

export async function sendPush(subscription: PushSubscription, message: { title: string; body: string | null; url: string | null; tag?: string }, keys: VapidKeys,
  options: { urgency?: "very-low" | "low" | "normal" | "high"; ttl?: number; fetcher?: typeof fetch } = {}): Promise<PushResult> {
  try {
    const endpoint = new URL(subscription.endpoint);
    if (endpoint.protocol !== "https:" && endpoint.hostname !== "127.0.0.1") return { ok: false, status: 0, gone: true, error: "Push endpoint must be https" };
    const payload = text(JSON.stringify({ title: message.title.slice(0, 120), body: (message.body ?? "").slice(0, 300), url: message.url ?? "/notifications", tag: message.tag }));
    const response = await (options.fetcher ?? fetch)(subscription.endpoint, {
      method: "POST",
      headers: { authorization: vapidHeader(subscription.endpoint, keys), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: String(options.ttl ?? 86400),
        urgency: options.urgency ?? "normal" },
      body: Buffer.from(encryptPayload(subscription, payload))
    });
    return { ok: response.status >= 200 && response.status < 300, status: response.status, gone: response.status === 404 || response.status === 410,
      error: response.ok ? undefined : `Push service returned ${response.status}` };
  } catch (error) {
    return { ok: false, status: 0, gone: false, error: error instanceof Error ? error.message.slice(0, 200) : "Push request failed" };
  }
}
