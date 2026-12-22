import { JwtService } from "@nestjs/jwt";
import { createDb, memberships, users, type Database } from "@nutreitor/db";
import { runMigrations } from "@nutreitor/db/migrate";
import { runSeed, SEED } from "@nutreitor/db/seed";
import bcrypt from "bcryptjs";
import { eq, inArray } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthService } from "../src/core/auth/auth.service.js";
import { TenantResolverService } from "../src/core/auth/tenant-resolver.service.js";
import type { ApiEnv } from "../src/core/config/app-config.module.js";
import { AdminDbService } from "../src/core/database/admin-db.service.js";
import { TenantDbService } from "../src/core/database/tenant-db.service.js";
import type { RateLimitService } from "../src/core/rate-limit/rate-limit.service.js";
import { PlatformAuthService } from "../src/modules/onboarding/platform-auth.js";
import { controlUrl } from "./test-db.js";

/**
 * Migración de bcrypt a argon2id (KAN-15), contra Postgres real: una cuenta con hash
 * bcrypt entra igual, queda guardada en argon2id y vuelve a entrar.
 */
const OWNER_URL = process.env.DATABASE_OWNER_URL!;
const APP_URL = process.env.DATABASE_URL!;
const TENANT_USER = "00000000-0000-0000-0000-0000000015a1";
const OPERATOR = "00000000-0000-0000-0000-0000000015a2";
const TENANT_EMAIL = "argon-tenant@nutreitor.test";
const OPERATOR_EMAIL = "argon-operador@nutreitor.test";
const PASSWORD = "clave-de-antes-1";

const env = {
  JWT_ACCESS_SECRET: "test-access-secret",
  ACCESS_TTL: "900s",
  REFRESH_TTL_DAYS: 30,
  PLATFORM_SESSION_TTL: "7200s",
  MFA_ENCRYPTION_KEY: "test-mfa-encryption-key-0123456789",
} as unknown as ApiEnv;

let owner: Database;
let ownerPool: pg.Pool;
let control: ReturnType<typeof createDb>;
let app: ReturnType<typeof createDb>;
let auth: AuthService;
let platform: PlatformAuthService;

async function hashOf(id: string): Promise<string> {
  const [u] = await owner.select({ h: users.hashedPassword }).from(users).where(eq(users.id, id));
  return u!.h;
}

beforeAll(async () => {
  await runMigrations(OWNER_URL);
  await runSeed(OWNER_URL);
  ({ db: owner, pool: ownerPool } = createDb(OWNER_URL));
  control = createDb(controlUrl());
  app = createDb(APP_URL);
  const legacy = bcrypt.hashSync(PASSWORD, 4);
  await owner.delete(users).where(inArray(users.id, [TENANT_USER, OPERATOR]));
  await owner.insert(users).values([
    { id: TENANT_USER, email: TENANT_EMAIL, fullName: "Argon Tenant", hashedPassword: legacy },
    { id: OPERATOR, email: OPERATOR_EMAIL, fullName: "Argon Operador", hashedPassword: legacy, isPlatformAdmin: true },
  ]);
  await owner.insert(memberships).values({
    userId: TENANT_USER,
    organizationId: SEED.orgDemo.id,
    region: SEED.orgDemo.region,
    role: "professional",
  });
  const admin = new AdminDbService(control.db);
  auth = new AuthService(admin, new TenantResolverService(admin), new JwtService({}), new TenantDbService(app.db), env);
  platform = new PlatformAuthService(admin, new JwtService({}), env, { check: async () => ({ ok: true, retryAfterSec: 0 }) } as unknown as RateLimitService);
});

afterAll(async () => {
  await owner?.delete(users).where(inArray(users.id, [TENANT_USER, OPERATOR]));
  await ownerPool?.end();
  await control?.pool.end();
  await app?.pool.end();
});

describe("migración de bcrypt a argon2id", () => {
  it("login del consultorio: entra con el hash bcrypt, queda en argon2id y vuelve a entrar", async () => {
    expect(await hashOf(TENANT_USER)).toMatch(/^\$2[aby]\$/);
    await expect(auth.login(SEED.orgDemo.slug, TENANT_EMAIL, PASSWORD)).resolves.toHaveProperty("accessToken");
    expect(await hashOf(TENANT_USER)).toMatch(/^\$argon2id\$/);
    await expect(auth.login(SEED.orgDemo.slug, TENANT_EMAIL, PASSWORD)).resolves.toHaveProperty("accessToken");
    await expect(auth.login(SEED.orgDemo.slug, TENANT_EMAIL, "otra-clave")).rejects.toThrow(/Credenciales/);
  });

  it("login de la consola de plataforma: igual", async () => {
    await expect(platform.login(OPERATOR_EMAIL, PASSWORD)).resolves.toHaveProperty("pendingToken");
    expect(await hashOf(OPERATOR)).toMatch(/^\$argon2id\$/);
    await expect(platform.login(OPERATOR_EMAIL, PASSWORD)).resolves.toHaveProperty("pendingToken");
  });

  it("una contraseña equivocada no toca el hash", async () => {
    await owner.update(users).set({ hashedPassword: bcrypt.hashSync(PASSWORD, 4) }).where(eq(users.id, OPERATOR));
    const before = await hashOf(OPERATOR);
    await expect(platform.login(OPERATOR_EMAIL, "otra-clave")).rejects.toThrow(/Credenciales/);
    expect(await hashOf(OPERATOR)).toBe(before);
  });
});
