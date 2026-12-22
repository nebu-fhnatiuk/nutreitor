import { sql } from "drizzle-orm";
import { bigint, boolean, integer, pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";

import { timestamps } from "./_shared.js";

/**
 * Identidad de plataforma. NO es una tabla de tenant: no lleva `tenant_id` ni
 * `region` y NO está bajo RLS. Guarda sólo la credencial y el nombre — nunca PHI.
 *
 * `email` es único GLOBAL: una persona = una credencial, que puede pertenecer a N
 * organizaciones vía `memberships`. El aislamiento multi-tenant no vive acá sino
 * en memberships y en las tablas de negocio (tenant-scoped, RLS).
 */
export const users = pgTable("users", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  email: text("email").notNull().unique(),
  hashedPassword: text("hashed_password").notNull(),
  fullName: text("full_name").notNull(),
  /** Operador de la plataforma (consola de aprobación). Se otorga a mano, nunca por API. */
  isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
  /** Último cambio de contraseña: invalida las sesiones emitidas antes (ADR 0029). */
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  /**
   * Segundo factor de la consola (KAN-14, ADR 0059): clave TOTP cifrada con
   * `MFA_ENCRYPTION_KEY`, alta confirmada y último paso usado (anti-replay).
   */
  totpSecretEnc: text("totp_secret_enc"),
  totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
  totpLastStep: bigint("totp_last_step", { mode: "number" }),
  /** Códigos fallidos seguidos y bloqueo, en la base: no depende de Redis (0060). */
  totpFailedCount: integer("totp_failed_count").notNull().default(0),
  totpLockedUntil: timestamp("totp_locked_until", { withTimezone: true }),
  ...timestamps,
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
