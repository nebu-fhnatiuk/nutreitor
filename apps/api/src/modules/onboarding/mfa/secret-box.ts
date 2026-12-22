import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Cifra la clave TOTP de un operador antes de guardarla (KAN-14, ADR 0059). Quien lea
 * la tabla `users` sin `MFA_ENCRYPTION_KEY` no puede generar códigos.
 *
 * AES-256-GCM, IV de 12 bytes al azar. El id del usuario va como AAD: una clave
 * cifrada copiada a otra fila no se descifra. El prefijo `v1` deja lugar a otro
 * esquema sin migrar las filas viejas de golpe.
 */
const VERSION = "v1";

function keyFrom(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

export function sealSecret(key: string, userId: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(key), iv);
  cipher.setAAD(Buffer.from(userId));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(":");
}

/** Lanza si el formato, la llave o el usuario no coinciden. */
export function openSecret(key: string, userId: string, sealed: string): string {
  const [version, iv, tag, ct] = sealed.split(":");
  if (version !== VERSION || !iv || !tag || !ct) throw new Error("Clave TOTP cifrada con un formato desconocido.");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(key), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
