import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * TOTP según RFC 6238 (KAN-14, ADR 0059): HMAC-SHA1, 6 dígitos, paso de 30 s. Es lo
 * que entienden todas las apps de autenticación (Google Authenticator, 1Password…).
 * Implementado con `node:crypto` y verificado contra los vectores del RFC.
 */
const PERIOD_S = 30;
const DIGITS = 6;
/** Pasos de tolerancia a cada lado, por la diferencia de reloj del teléfono. */
const WINDOW = 1;
const ISSUER = "Nutreitor";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Clave nueva: 20 bytes (160 bits, lo que recomienda el RFC 4226) en base32. */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

export function currentStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / PERIOD_S);
}

/** Código de 6 dígitos para un paso. */
export function totpAt(secretB32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secretB32)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(bin % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * Paso que corresponde al código (dentro de la ventana), o `null`. Devolver el paso
 * deja que quien llama rechace un código ya usado.
 */
export function matchStep(secretB32: string, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = currentStep(nowMs);
  const given = Buffer.from(code);
  for (let d = -WINDOW; d <= WINDOW; d++) {
    if (timingSafeEqual(Buffer.from(totpAt(secretB32, now + d)), given)) return now + d;
  }
  return null;
}

/** URI que codifica el QR del alta (formato de Google Authenticator). */
export function otpauthUri(secretB32: string, account: string): string {
  const label = encodeURIComponent(`${ISSUER}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${ISSUER}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD_S}`;
}

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("Clave TOTP inválida.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
