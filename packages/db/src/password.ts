import argon2 from "argon2";
import bcrypt from "bcryptjs";

/**
 * Hash de contraseñas (KAN-15). Las nuevas van con argon2id y los parámetros mínimos
 * que recomienda OWASP (19 MiB, 2 pasadas, 1 hilo): resistente a GPU sin pedirle
 * demasiada memoria a una tarea chica de Fargate.
 *
 * Las cuentas viejas tienen bcrypt: se siguen verificando y, cuando el login sale
 * bien, se rehashean con argon2id (`needsRehash`). Nadie tiene que resetear nada.
 */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

const isBcrypt = (hash: string): boolean => /^\$2[aby]\$/.test(hash);

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, OPTIONS);
}

/** true si la contraseña coincide. Un hash roto o desconocido es false, nunca un error. */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    if (isBcrypt(hash)) return await bcrypt.compare(password, hash);
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** true si el hash no es argon2id con los parámetros de hoy (bcrypt, o argon2 viejo). */
export function needsRehash(hash: string): boolean {
  if (isBcrypt(hash)) return true;
  try {
    return argon2.needsRehash(hash, OPTIONS);
  } catch {
    return true;
  }
}

/**
 * Hash fijo para igualar el costo del login cuando el usuario no existe (sin esto,
 * un email inexistente respondería más rápido → enumeración).
 */
export const timingEqualizerHash: Promise<string> = hashPassword("nutreitor::timing::equalizer");
