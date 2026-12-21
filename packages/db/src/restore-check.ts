import pg from "pg";

/**
 * Chequeo del simulacro de restore (KAN-18, docs/runbooks/restore-drill.md).
 *
 * Corre en la tarea de migraciones contra la instancia restaurada: toma las
 * credenciales de DATABASE_OWNER_URL y les cambia el host por RESTORE_DB_HOST, así
 * no hace falta crear otro secreto. Sólo lee: cuenta filas y mira el último evento de
 * auditoría, que da una idea de cuán reciente es lo que se recuperó.
 */
export interface RestoreCheckResult {
  counts: Record<string, number>;
  latestAuditAt: string | null;
}

const TABLES = ["organizations", "users", "patients", "meal_plans", "audit_log"] as const;

/** Cambia sólo el host de una URL de Postgres. */
export function withHost(url: string, host: string): string {
  const u = new URL(url);
  u.hostname = host;
  return u.toString();
}

export async function restoreCheck(ownerUrl: string): Promise<RestoreCheckResult> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      counts[table] = Number(rows[0]?.n ?? 0);
    }
    const { rows } = await client.query<{ latest: Date | null }>(
      "SELECT max(created_at) AS latest FROM audit_log",
    );
    const latest = rows[0]?.latest ?? null;
    return { counts, latestAuditAt: latest ? latest.toISOString() : null };
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const owner = process.env.DATABASE_OWNER_URL;
  const host = process.env.RESTORE_DB_HOST;
  if (!owner || !host) {
    console.error("Faltan DATABASE_OWNER_URL y RESTORE_DB_HOST.");
    process.exit(1);
  }
  restoreCheck(withHost(owner, host))
    .then((result) => {
      console.log(JSON.stringify({ restore_check: result }));
      if (!result.counts.organizations) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
