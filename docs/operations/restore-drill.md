# Simulacro de restore

Comprueba que los backups de RDS sirven y mide cuánto tardamos en volver (ADR 0056).
Objetivos: **RPO ≤ 5 min**, **RTO ≤ 1 h**. Correrlo una vez por trimestre en cada
entorno y después de cualquier cambio en la base o en los backups.

## Qué hace

[`infra/scripts/restore-drill.sh`](../../infra/scripts/restore-drill.sh):

1. Lee la salida de Terraform del entorno (`terraform output -json stack`).
2. Pregunta a RDS el último punto restaurable (`LatestRestorableTime`) y la red de la
   instancia original.
3. Restaura a una instancia nueva `nutreitor-<entorno>-restore-<fecha>`:
   `db.t4g.micro`, una zona, sin acceso público, misma subnet group y security group.
4. Corre la tarea `migrate` con el comando `node /app/packages/db/dist/restore-check.js`
   y `RESTORE_DB_HOST` apuntando a la instancia restaurada. El chequeo usa las
   credenciales del rol owner (cambia sólo el host), cuenta filas de `organizations`,
   `users`, `patients`, `meal_plans` y `audit_log` y devuelve el último evento de
   auditoría. Falla si no hay organizaciones.
5. Borra la instancia (`--skip-final-snapshot --delete-automated-backups`). Si el script
   se corta (error o Ctrl-C) la borra igual.
6. Imprime `RPO` (inicio − último punto restaurable) y `RTO_restore` (inicio → chequeo
   OK).

`RTO_restore` mide el restore y el chequeo. El RTO completo suma lo que figura en el
[runbook](runbook.md#restaurar-en-serio): renombrar instancias y redeployar, unos
10 minutos más.

## Cómo correrlo

Requisitos: `aws`, `jq`, `terraform`, sesión de SSO del entorno y el state inicializado
en `infra/terraform/envs/<entorno>`.

```bash
aws sso login --profile nutreitor
export AWS_PROFILE=nutreitor
infra/scripts/restore-drill.sh staging
```

Para ver los comandos sin ejecutarlos:

```bash
DRY_RUN=1 infra/scripts/restore-drill.sh staging
```

Cuesta unos centavos: una `db.t4g.micro` durante el rato que dura (en general entre
15 y 30 minutos) y una tarea de Fargate de un minuto.

## Mediciones

| Fecha | Entorno | RPO | RTO_restore | Filas (orgs / pacientes) | Quién |
|---|---|---|---|---|---|
| | | | | | |
