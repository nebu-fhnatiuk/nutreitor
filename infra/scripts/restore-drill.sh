#!/usr/bin/env bash
# Simulacro de restore (KAN-18, docs/runbooks/restore-drill.md).
#
# Restaura la base del entorno al último punto posible en una instancia aparte,
# corre el chequeo de datos en la tarea migrate contra esa instancia, mide RPO y RTO
# y borra la instancia. No toca la base del entorno.
#
#   infra/scripts/restore-drill.sh staging
#   DRY_RUN=1 infra/scripts/restore-drill.sh staging   # imprime los comandos aws
#
# STACK_JSON puede traer la salida de `terraform output -json stack` (para probar
# el script sin Terraform ni estado).
set -euo pipefail

ENV="${1:-}"
if [[ "$ENV" != "staging" && "$ENV" != "prod" ]]; then
  echo "Uso: $0 <staging|prod>" >&2
  exit 2
fi

for cmd in aws jq terraform; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    if [[ "$cmd" == "terraform" && -n "${STACK_JSON:-}" ]]; then continue; fi
    echo "Falta $cmd en el PATH." >&2
    exit 2
  fi
done

export AWS_REGION="${AWS_REGION:-us-east-1}"
DRY_RUN="${DRY_RUN:-0}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

run() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "+ $*" >&2
  else
    "$@"
  fi
}

if [[ -z "${STACK_JSON:-}" ]]; then
  STACK_JSON="$(terraform -chdir="$ROOT/infra/terraform/envs/$ENV" output -json stack)"
fi

SOURCE_DB="$(jq -r '.db_instance_id' <<<"$STACK_JSON")"
CLUSTER="$(jq -r '.cluster_name' <<<"$STACK_JSON")"
TASK_DEF="$(jq -r '.migrate_task_definition' <<<"$STACK_JSON")"
SUBNETS="$(jq -r '.migrate_network.subnets | join(",")' <<<"$STACK_JSON")"
SGS="$(jq -r '.migrate_network.security_groups | join(",")' <<<"$STACK_JSON")"
LOG_GROUP="/ecs/${SOURCE_DB}/migrate"
TARGET_DB="nutreitor-${ENV}-restore-$(date -u +%Y%m%d%H%M)"
START="$(date -u +%s)"
CREATED=0

cleanup() {
  if [[ "$CREATED" == "1" ]]; then
    echo "Borrando la instancia de prueba ${TARGET_DB}…"
    run aws rds delete-db-instance --db-instance-identifier "$TARGET_DB" \
      --skip-final-snapshot --delete-automated-backups >/dev/null || \
      echo "No se pudo borrar $TARGET_DB: si se llegó a crear, borrarla a mano (sigue cobrando)." >&2
    CREATED=0
  fi
}
trap cleanup EXIT
trap "exit 130" INT TERM

# 1) Punto al que se puede volver y red de la instancia original.
if [[ "$DRY_RUN" == "1" ]]; then
  LATEST="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  SUBNET_GROUP="<db-subnet-group>"
  DB_SGS="<db-security-group>"
else
  SOURCE_JSON="$(aws rds describe-db-instances --db-instance-identifier "$SOURCE_DB" --query 'DBInstances[0]')"
  LATEST="$(jq -r '.LatestRestorableTime' <<<"$SOURCE_JSON")"
  SUBNET_GROUP="$(jq -r '.DBSubnetGroup.DBSubnetGroupName' <<<"$SOURCE_JSON")"
  DB_SGS="$(jq -r '[.VpcSecurityGroups[].VpcSecurityGroupId] | join(" ")' <<<"$SOURCE_JSON")"
fi
echo "Restaurando $SOURCE_DB al $LATEST en ${TARGET_DB}…"

# 2) Restore a una instancia nueva, chica y sin acceso público. CREATED va antes de la
# llamada: si se corta mientras corre (Ctrl-C, timeout), la instancia puede existir
# igual y el trap tiene que intentar borrarla.
CREATED=1
# shellcheck disable=SC2086 # DB_SGS lleva varios ids separados por espacio
run aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier "$SOURCE_DB" \
  --target-db-instance-identifier "$TARGET_DB" \
  --use-latest-restorable-time \
  --db-instance-class db.t4g.micro \
  --db-subnet-group-name "$SUBNET_GROUP" \
  --vpc-security-group-ids $DB_SGS \
  --no-multi-az \
  --no-publicly-accessible \
  --no-deletion-protection >/dev/null

if [[ "$DRY_RUN" == "1" ]]; then
  HOST="<endpoint de $TARGET_DB>"
else
  aws rds wait db-instance-available --db-instance-identifier "$TARGET_DB"
  HOST="$(aws rds describe-db-instances --db-instance-identifier "$TARGET_DB" \
    --query 'DBInstances[0].Endpoint.Address' --output text)"
fi
echo "Instancia disponible: $HOST"

# 3) Chequeo de datos en la tarea migrate (tiene el secreto owner y llega a la base).
OVERRIDES="$(jq -cn --arg host "$HOST" '{containerOverrides: [{
  name: "migrate",
  command: ["node", "/app/packages/db/dist/restore-check.js"],
  environment: [{name: "RESTORE_DB_HOST", value: $host}]
}]}')"
NETWORK="awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SGS],assignPublicIp=DISABLED}"

if [[ "$DRY_RUN" == "1" ]]; then
  run aws ecs run-task --cluster "$CLUSTER" --task-definition "$TASK_DEF" \
    --launch-type FARGATE --network-configuration "$NETWORK" --overrides "$OVERRIDES"
  EXIT_CODE=0
else
  TASK_ARN="$(aws ecs run-task --cluster "$CLUSTER" --task-definition "$TASK_DEF" \
    --launch-type FARGATE --network-configuration "$NETWORK" --overrides "$OVERRIDES" \
    --query 'tasks[0].taskArn' --output text)"
  aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$TASK_ARN"
  EXIT_CODE="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK_ARN" \
    --query 'tasks[0].containers[?name==`migrate`].exitCode | [0]' --output text)"
  aws logs get-log-events --log-group-name "$LOG_GROUP" \
    --log-stream-name "migrate/migrate/${TASK_ARN##*/}" \
    --query 'events[].message' --output text || true
fi

END="$(date -u +%s)"

# 4) Borrar la instancia (también lo hace el trap si algo falló antes).
cleanup

if [[ "$EXIT_CODE" != "0" ]]; then
  echo "El chequeo de datos falló (exit $EXIT_CODE)." >&2
  exit 1
fi

if date -u -d "$LATEST" +%s >/dev/null 2>&1; then
  LATEST_S="$(date -u -d "$LATEST" +%s)"
else
  LATEST_S="$(date -u -j -f "%Y-%m-%dT%H:%M:%S" "${LATEST%%[.+Z]*}" +%s)"
fi
echo "RPO: $(( (START - LATEST_S) / 60 )) min (objetivo ≤ 5)"
echo "RTO_restore: $(( (END - START) / 60 )) min (objetivo ≤ 60)"
