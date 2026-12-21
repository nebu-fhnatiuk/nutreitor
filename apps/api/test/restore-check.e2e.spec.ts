import { createDb } from "@nutreitor/db";
import { restoreCheck, withHost } from "@nutreitor/db/restore-check";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Chequeo del simulacro de restore (KAN-18): corre en la tarea migrate contra la
 * instancia restaurada. Contra Postgres real.
 */
const OWNER_URL = process.env.DATABASE_OWNER_URL!;
const SLUG = `restore-${Math.random().toString(36).slice(2, 8)}`;

let pool: pg.Pool;

beforeAll(async () => {
  ({ pool } = createDb(OWNER_URL));
  await pool.query(
    "INSERT INTO organizations (name, slug, region) VALUES ('Restore', $1, 'us-east-1')",
    [SLUG],
  );
});

afterAll(async () => {
  await pool.query("DELETE FROM organizations WHERE slug = $1", [SLUG]);
  await pool.end();
});

describe("withHost", () => {
  it("cambia sólo el host y conserva usuario, contraseña, puerto, base y query", () => {
    expect(withHost("postgresql://u:p@a:5432/n?sslmode=verify-full", "b")).toBe(
      "postgresql://u:p@b:5432/n?sslmode=verify-full",
    );
  });

  it("conserva una contraseña con caracteres codificados", () => {
    expect(withHost("postgresql://u:p%40ss@a:5432/n", "b.rds.amazonaws.com")).toBe(
      "postgresql://u:p%40ss@b.rds.amazonaws.com:5432/n",
    );
  });
});

describe("restoreCheck", () => {
  it("cuenta las tablas clave y devuelve el último evento de auditoría", async () => {
    const result = await restoreCheck(OWNER_URL);

    expect(Object.keys(result.counts).sort()).toEqual(
      ["audit_log", "meal_plans", "organizations", "patients", "users"].sort(),
    );
    expect(result.counts.organizations).toBeGreaterThanOrEqual(1);
    for (const n of Object.values(result.counts)) expect(Number.isInteger(n)).toBe(true);
    if (result.latestAuditAt !== null) {
      expect(new Date(result.latestAuditAt).toISOString()).toBe(result.latestAuditAt);
    }
  });
});
