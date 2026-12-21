import { sql } from "drizzle-orm";
import { pgTable, uuid, date, jsonb, timestamp, index, foreignKey } from "drizzle-orm/pg-core";

import { tenantColumns } from "./_shared.js";
import { organizations } from "./organizations.js";
import { patients } from "./patients.js";

/**
 * Registro de comida desde la foto (KAN-110). `meal` con la forma de `planMealSchema`
 * (validado por la API); la foto no se guarda. Sin UPDATE: se corrige borrando y
 * volviendo a registrar. RLS `tenant_isolation`.
 */
export const foodLogs = pgTable(
  "food_logs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ...tenantColumns,
    patientId: uuid("patient_id").notNull(),
    loggedDate: date("logged_date").notNull(),
    meal: jsonb("meal").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("food_logs_patient_idx").on(table.patientId, table.loggedDate.desc()),
    foreignKey({ columns: [table.tenantId], foreignColumns: [organizations.id], name: "food_logs_tenant_id_fk" }).onDelete("cascade"),
    foreignKey({ columns: [table.patientId], foreignColumns: [patients.id], name: "food_logs_patient_id_fk" }).onDelete("cascade"),
  ],
);
