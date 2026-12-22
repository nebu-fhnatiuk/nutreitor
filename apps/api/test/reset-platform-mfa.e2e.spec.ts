import { createDb, users, type Database } from "@nutreitor/db";
import { resetPlatformMfa } from "@nutreitor/db/reset-platform-mfa";
import { eq, inArray } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Reset del segundo factor de un operador (KAN-14): sólo por CLI, con el rol owner.
 * En el próximo login el operador vuelve al alta con QR.
 */
const OWNER_URL = process.env.DATABASE_OWNER_URL!;
const RUN = Math.random().toString(36).slice(2, 8);
const OPERATOR_EMAIL = `mfa-reset-${RUN}@nutreitor.test`;
const TENANT_EMAIL = `mfa-reset-tenant-${RUN}@nutreitor.test`;

let db: Database;
let pool: pg.Pool;

async function find(email: string) {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return u!;
}

beforeAll(async () => {
  ({ db, pool } = createDb(OWNER_URL));
  const mfa = {
    totpSecretEnc: "v1:a:b:c",
    totpEnabledAt: new Date(),
    totpLastStep: 123,
    totpFailedCount: 3,
    totpLockedUntil: new Date(Date.now() + 60_000),
  };
  await db.insert(users).values([
    { email: OPERATOR_EMAIL, fullName: "Operadora", hashedPassword: "x", isPlatformAdmin: true, ...mfa },
    { email: TENANT_EMAIL, fullName: "Admin de club", hashedPassword: "x", ...mfa },
  ]);
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.email, [OPERATOR_EMAIL, TENANT_EMAIL]));
  await pool.end();
});

describe("resetPlatformMfa", () => {
  it("borra la clave, el alta y el último paso del operador", async () => {
    expect(await resetPlatformMfa(OWNER_URL, ` ${OPERATOR_EMAIL.toUpperCase()} `)).toBe("reset");
    const u = await find(OPERATOR_EMAIL);
    expect(u.totpSecretEnc).toBeNull();
    expect(u.totpEnabledAt).toBeNull();
    expect(u.totpLastStep).toBeNull();
    expect(u.totpFailedCount).toBe(0);
    expect(u.totpLockedUntil).toBeNull();
  });

  it("no toca a quien no es operador", async () => {
    expect(await resetPlatformMfa(OWNER_URL, TENANT_EMAIL)).toBe("not_found");
    expect((await find(TENANT_EMAIL)).totpSecretEnc).toBe("v1:a:b:c");
  });
});
