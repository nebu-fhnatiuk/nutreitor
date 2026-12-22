import { JwtService } from "@nestjs/jwt";
import { createDb, users, type Database } from "@nutreitor/db";
import { runMigrations } from "@nutreitor/db/migrate";
import { hashPassword } from "@nutreitor/db/password";
import { eq } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ApiEnv } from "../src/core/config/app-config.module.js";
import { AdminDbService } from "../src/core/database/admin-db.service.js";
import { checkRateLimit, type CounterStore } from "../src/core/rate-limit/rate-limiter.js";
import type { RateLimitService } from "../src/core/rate-limit/rate-limit.service.js";
import { openSecret } from "../src/modules/onboarding/mfa/secret-box.js";
import { currentStep, totpAt } from "../src/modules/onboarding/mfa/totp.js";
import { PlatformAuthService } from "../src/modules/onboarding/platform-auth.js";
import { controlUrl } from "./test-db.js";

/**
 * Segundo factor de la consola (KAN-14): sin código TOTP no hay sesión de plataforma.
 * Contra Postgres real, con el rol del plano de control.
 */
const OWNER_URL = process.env.DATABASE_OWNER_URL!;
const OPERATOR = "00000000-0000-0000-0000-0000000014a1";
const EMAIL = "mfa-operador@nutreitor.test";
const PASSWORD = "clave-del-operador-1";
const KEY = "test-mfa-encryption-key-0123456789";

const env = {
  JWT_ACCESS_SECRET: "test-access-secret",
  PLATFORM_SESSION_TTL: "7200s",
  MFA_ENCRYPTION_KEY: KEY,
} as unknown as ApiEnv;

/** Limitador en memoria con la misma lógica que el de Redis. */
function memoryLimiter(): RateLimitService {
  const counts = new Map<string, number>();
  const store: CounterStore = {
    hit: async (key) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
  };
  return { check: (rule, subject) => checkRateLimit(store, rule, subject) } as RateLimitService;
}

/** Redis caído: el limitador deja pasar todo (fail-open, ADR 0017). */
const openLimiter = { check: async () => ({ ok: true, retryAfterSec: 0 }) } as unknown as RateLimitService;

let owner: Database;
let ownerPool: pg.Pool;
let control: ReturnType<typeof createDb>;
let auth: PlatformAuthService;
const jwt = new JwtService({});

async function row() {
  const [u] = await owner.select().from(users).where(eq(users.id, OPERATOR));
  return u!;
}

/** Código vigente de la clave guardada (la que ve la app del teléfono). */
async function codeAt(nowMs: number): Promise<string> {
  const u = await row();
  return totpAt(openSecret(KEY, OPERATOR, u.totpSecretEnc!), currentStep(nowMs));
}

/** Operador con el alta confirmada; devuelve el instante del código usado. */
async function enrolled(): Promise<number> {
  const { pendingToken } = await auth.login(EMAIL, PASSWORD);
  await auth.enroll(pendingToken);
  const t = Date.now();
  await auth.verifyCode(pendingToken, await codeAt(t), t);
  return t;
}

beforeAll(async () => {
  await runMigrations(OWNER_URL);
  ({ db: owner, pool: ownerPool } = createDb(OWNER_URL));
  control = createDb(controlUrl());
  await owner.delete(users).where(eq(users.id, OPERATOR));
  await owner.insert(users).values({
    id: OPERATOR,
    email: EMAIL,
    fullName: "Operadora MFA",
    hashedPassword: await hashPassword(PASSWORD),
    isPlatformAdmin: true,
  });
});

beforeEach(async () => {
  auth = new PlatformAuthService(new AdminDbService(control.db), jwt, env, memoryLimiter());
  await owner
    .update(users)
    .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, totpFailedCount: 0, totpLockedUntil: null, passwordChangedAt: null })
    .where(eq(users.id, OPERATOR));
});

afterAll(async () => {
  await owner?.delete(users).where(eq(users.id, OPERATOR));
  await ownerPool?.end();
  await control?.pool.end();
});

describe("consola de plataforma con segundo factor", () => {
  it("la contraseña sola no da sesión: pide el alta y el pase no sirve de sesión", async () => {
    const res = await auth.login(EMAIL, PASSWORD);
    expect(res.next).toBe("enroll");
    expect(res).not.toHaveProperty("token");
    expect(await auth.verify(res.pendingToken)).toBeNull();
  });

  it("con la contraseña incorrecta no hay pase", async () => {
    await expect(auth.login(EMAIL, "otra-clave")).rejects.toThrow(/Credenciales/);
  });

  it("alta: QR + código confirman y emiten una sesión que pasa el guard", async () => {
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const enrollment = await auth.enroll(pendingToken);
    expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(enrollment.otpauthUri).toContain(`secret=${enrollment.secret}`);
    expect(enrollment.qrSvg).toMatch(/^<svg/);
    const u = await row();
    expect(u.totpSecretEnc).not.toContain(enrollment.secret);
    expect(u.totpEnabledAt).toBeNull();

    const t = Date.now();
    const { token, me } = await auth.verifyCode(pendingToken, await codeAt(t), t);
    expect(me).toMatchObject({ id: OPERATOR, email: EMAIL });
    expect(await auth.verify(token)).toMatchObject({ id: OPERATOR });
    expect((await row()).totpEnabledAt).not.toBeNull();
  });

  it("con el alta hecha, el próximo login pide el código y no deja rehacer el alta", async () => {
    await enrolled();
    const { pendingToken, next } = await auth.login(EMAIL, PASSWORD);
    expect(next).toBe("verify");
    await expect(auth.enroll(pendingToken)).rejects.toThrow(/ya tiene/);
  });

  it("un código incorrecto no da sesión", async () => {
    await enrolled();
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const t = Date.now();
    const good = await codeAt(t);
    const bad = good === "000000" ? "111111" : "000000";
    await expect(auth.verifyCode(pendingToken, bad, t)).rejects.toThrow(/Código/);
  });

  it("el mismo código no sirve dos veces (replay)", async () => {
    const t0 = await enrolled();
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    // El código del alta ya se usó; uno del paso siguiente sí vale, una sola vez.
    await expect(auth.verifyCode(pendingToken, await codeAt(t0), t0)).rejects.toThrow(/Código/);
    const t1 = t0 + 30_000;
    await auth.verifyCode(pendingToken, await codeAt(t1), t1);
    const again = await auth.login(EMAIL, PASSWORD);
    const twice = await Promise.allSettled([
      auth.verifyCode(again.pendingToken, await codeAt(t1), t1),
      auth.verifyCode(again.pendingToken, await codeAt(t1), t1),
    ]);
    expect(twice.every((r) => r.status === "rejected")).toBe(true);
  });

  it("dos pedidos simultáneos con un código nuevo: sólo uno entra", async () => {
    const t0 = await enrolled();
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const t1 = t0 + 30_000;
    const code = await codeAt(t1);
    const res = await Promise.allSettled([
      auth.verifyCode(pendingToken, code, t1),
      auth.verifyCode(pendingToken, code, t1),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("una sesión sin la marca de segundo factor se rechaza", async () => {
    const legacy = await jwt.signAsync(
      { sub: OPERATOR },
      { secret: env.JWT_ACCESS_SECRET, audience: "nutreitor-platform", expiresIn: "1h" },
    );
    expect(await auth.verify(legacy)).toBeNull();
  });

  it("el pase deja de valer si la contraseña cambió después", async () => {
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    await owner
      .update(users)
      .set({ passwordChangedAt: new Date(Date.now() + 5_000) })
      .where(eq(users.id, OPERATOR));
    await expect(auth.enroll(pendingToken)).rejects.toThrow(/Sesión/);
  });

  it("corta después de 5 intentos de código en 5 minutos", async () => {
    await enrolled();
    // El intento del alta también cuenta; se arranca con el contador limpio.
    auth = new PlatformAuthService(new AdminDbService(control.db), jwt, env, memoryLimiter());
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const t = Date.now();
    const bad = (await codeAt(t)) === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      await expect(auth.verifyCode(pendingToken, bad, t)).rejects.toThrow(/Código/);
    }
    await expect(auth.verifyCode(pendingToken, await codeAt(t), t)).rejects.toMatchObject({ status: 429 });
  });

  it("con Redis caído, 5 códigos fallidos bloquean al operador 5 minutos (en la base)", async () => {
    const t0 = await enrolled();
    auth = new PlatformAuthService(new AdminDbService(control.db), jwt, env, openLimiter);
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const t1 = t0 + 30_000;
    const bad = (await codeAt(t1)) === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      await expect(auth.verifyCode(pendingToken, bad, t1)).rejects.toThrow(/Código/);
    }
    await expect(auth.verifyCode(pendingToken, await codeAt(t1), t1)).rejects.toMatchObject({ status: 429 });
    const u = await row();
    expect(u.totpLockedUntil!.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    // Un pase nuevo no saltea el bloqueo.
    const again = await auth.login(EMAIL, PASSWORD);
    await expect(auth.verifyCode(again.pendingToken, await codeAt(t1), t1)).rejects.toMatchObject({ status: 429 });
  });

  it("un código correcto reinicia la cuenta de fallidos", async () => {
    const t0 = await enrolled();
    auth = new PlatformAuthService(new AdminDbService(control.db), jwt, env, openLimiter);
    const { pendingToken } = await auth.login(EMAIL, PASSWORD);
    const t1 = t0 + 30_000;
    const t2 = t0 + 60_000;
    const badAt = async (t: number) => ((await codeAt(t)) === "000000" ? "111111" : "000000");
    for (let i = 0; i < 4; i++) await expect(auth.verifyCode(pendingToken, await badAt(t1), t1)).rejects.toThrow(/Código/);
    await auth.verifyCode(pendingToken, await codeAt(t1), t1);
    const again = await auth.login(EMAIL, PASSWORD);
    for (let i = 0; i < 4; i++) await expect(auth.verifyCode(again.pendingToken, await badAt(t2), t2)).rejects.toThrow(/Código/);
    await expect(auth.verifyCode(again.pendingToken, await codeAt(t2), t2)).resolves.toHaveProperty("token");
  });
});
