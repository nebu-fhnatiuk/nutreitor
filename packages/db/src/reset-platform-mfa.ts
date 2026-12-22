import pg from "pg";

/**
 * Resetea el segundo factor de un operador de plataforma (KAN-14, ADR 0059): borra la
 * clave TOTP, el alta y el último paso usado. En el próximo login vuelve al alta con
 * QR. Sirve si perdió el teléfono, o después de rotar `MFA_ENCRYPTION_KEY`.
 *
 * Es la única forma de hacerlo: no hay endpoint web. Corre con el rol owner
 * (DATABASE_OWNER_URL), en la tarea de migraciones, como `create-platform-operator`.
 */
export type MfaResetResult = "reset" | "not_found";

export async function resetPlatformMfa(ownerUrl: string, email: string): Promise<MfaResetResult> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      `UPDATE users
          SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL,
              totp_failed_count = 0, totp_locked_until = NULL
        WHERE email = $1 AND is_platform_admin`,
      [email.trim().toLowerCase()],
    );
    return rowCount ? "reset" : "not_found";
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const owner = process.env.DATABASE_OWNER_URL;
  const email = process.env.OPERATOR_EMAIL;
  if (!owner) throw new Error("DATABASE_OWNER_URL no está seteada.");
  if (!email) throw new Error("Falta OPERATOR_EMAIL.");
  resetPlatformMfa(owner, email)
    .then((result) => {
      console.log(result === "reset" ? "Segundo factor reseteado." : "No hay un operador con ese email.");
      if (result !== "reset") process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
