# KAN-18 Backups con restore probado y observabilidad — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que la plataforma avise por mail cuando algo anda mal, deje logs de acceso y de red, tenga WAF en CloudFront y un simulacro de restore que mida RPO/RTO.

**Architecture:** Módulos nuevos de Terraform (`logs`, `observability`) y cambios en `network`, `edge`, `data`, `ecs` y `stack`, todo bajo `infra/terraform` (ADR 0047). La cola del worker se mide con una línea JSON en su log y un metric filter de CloudWatch. El restore es un script con la CLI de AWS más un chequeo en `packages/db` que corre en la tarea `migrate`.

**Tech Stack:** Terraform ≥ 1.11 (local 1.14.9), `hashicorp/aws ~> 6.0`, `terraform test` con `mock_provider`; Node/TypeScript (BullMQ, pg, vitest); bash + AWS CLI v2.

**Spec:** `docs/superpowers/specs/2026-12-21-kan-18-observabilidad-design.md`

## Global Constraints

- Objetivos: **RPO ≤ 5 min**, **RTO ≤ 1 h**.
- Alarmas: topic SNS `<name>-alarms` cifrado con la llave KMS del entorno, suscripción `email` a `var.alarm_email` (sin default, nunca en el repo), `alarm_actions` y `ok_actions` al topic, `treat_missing_data = "notBreaching"`.
- Umbrales por defecto (variables): 5xx de la app > 10 en 5 min ×2; 5xx del ALB > 10 en 5 min; `TargetResponseTime` p95 > 2 s ×3 de 5 min; `UnHealthyHostCount` > 0 5 min; CloudFront `5xxErrorRate` > 5 % 10 min; RDS CPU > 80 % 15 min; `DatabaseConnections` > `db_connections_alarm_threshold`; `FreeStorageSpace` < 20 % de `db_allocated_storage_gb`; Redis `DatabaseMemoryUsagePercentage` > 80 % 10 min; `QueueWaiting` > 100 15 min; `JobsFailedFinal` suma en 1 h > 0.
- Servicio que no levanta: EventBridge (`ECS Deployment State Change` / `SERVICE_DEPLOYMENT_FAILED`, `ECS Service Action` / `SERVICE_TASK_START_IMPAIRED`) del cluster del entorno → SNS.
- Bucket de logs `<name>-logs`: acceso público bloqueado, SSE-S3, lifecycle a `access_logs_retention_days` (staging 30, prod 365). Prefijos `alb/`, `cloudfront/root/`, `cloudfront/app/`, `vpc/`.
- Logs de CloudFront v2 **sin** el campo de query string (las búsquedas de pacientes van por query). Flow logs `ALL`, agregación 600 s.
- WAF: una `aws_wafv2_web_acl` scope `CLOUDFRONT` (provider `aws.us_east_1`) en las dos distribuciones; reglas IpReputation, CommonRuleSet, KnownBadInputs, SQLi y límite por IP (default 2000 / 5 min); `waf_mode = "count" | "block"`, default `"count"`; `SizeRestrictions_BODY` en `count` siempre.
- Región us-east-1 (ADR 0048). Sin credenciales de AWS en esta máquina: nada de `plan`/`apply` reales; verificar con `terraform fmt`, `validate` y `terraform test`.
- Ningún mail, cuenta ni secreto en el repo. Prosa de docs en español de Argentina, identificadores en inglés.
- Costo objetivo ~US$ 15/mes por entorno; si no cierra, recortar primero flow logs (`REJECT`), después retención de prod.

## Review Focus

1. Con `waf_mode = "block"` la subida de la foto (cuerpo de hasta 3 MB) no debe bloquearse: `SizeRestrictions_BODY` sigue en `count` → test en Task 3.
2. Un entorno sin tráfico (staging de noche, worker sin emitir) no debe mandar alarmas: todas con `notBreaching` → assert en Task 4.
3. Un simulacro cortado a la mitad (Ctrl-C, error) no debe dejar una instancia RDS cobrando → `trap` de limpieza y modo `DRY_RUN=1` verificable → Task 6.
4. El ALB no puede activar access logs antes de que exista la política del bucket (el apply falla) → el nombre del bucket sale del módulo `logs` con dependencia de la política → assert/revisión en Task 2.
5. Los logs nuevos no deben llevar datos de salud: CloudFront sin query string; el ALB sí guarda la query (no se puede excluir) y eso queda documentado en el ADR con el acceso restringido al bucket → Task 3 y Task 7.

---

### Task 1: Métrica de la cola del worker

**Files:**
- Create: `apps/worker/src/metrics.ts`
- Modify: `apps/worker/src/main.ts`
- Test: `apps/worker/test/metrics.spec.ts`

**Interfaces:**
- Produces: una línea JSON por minuto en stdout del worker con `{"metric":"worker_queue","waiting":n,"delayed":n,"active":n,"failed_final":k}`. La Task 4 la convierte en métricas `QueueWaiting` (`$.waiting`) y `JobsFailedFinal` (`$.failed_final`) con metric filters sobre `/ecs/<name>/worker`.
- `queueMetricsLine(counts: { waiting: number; delayed: number; active: number }, failedFinal: number): string`
- `isFinalFailure(job: { attemptsMade: number; opts: { attempts?: number } }): boolean` (true si `attemptsMade >= (opts.attempts ?? 1)`, evaluado en el evento `failed`, cuando BullMQ ya incrementó `attemptsMade`).

Ruling del plan: se usa metric filter y no Embedded Metric Format, porque el driver `awslogs` de Fargate no garantiza la extracción EMF. Por eso no hace falta `METRICS_ENVIRONMENT` (decisión 3 del spec queda reemplazada: el namespace lleva el nombre del entorno, ver Task 4).

- [ ] **Step 1: Test que falla** — `apps/worker/test/metrics.spec.ts`:
  - `queueMetricsLine({waiting:3,delayed:1,active:2}, 4)` parseado con `JSON.parse` es `{metric:"worker_queue",waiting:3,delayed:1,active:2,failed_final:4}` y no tiene saltos de línea.
  - `isFinalFailure({attemptsMade:5, opts:{attempts:5}})` → true; `({attemptsMade:2, opts:{attempts:5}})` → false; `({attemptsMade:1, opts:{}})` → true.
- [ ] **Step 2:** `cd apps/worker && npx vitest run test/metrics.spec.ts` → FAIL (módulo inexistente). (Con las variables de la base de prueba exportadas como en la memoria local; el test no toca la base.)
- [ ] **Step 3: Implementar** `metrics.ts` y en `main.ts`: un contador `failedFinal` que el listener `failed` incrementa si `isFinalFailure(job)`; un `setInterval` de 60 s que hace `queue.getJobCounts("waiting","delayed","active")`, imprime `queueMetricsLine(...)` con `console.log` y pone el contador en 0; si `getJobCounts` falla, no imprime y conserva el contador. `shutdown` limpia el intervalo.
- [ ] **Step 4:** `npx vitest run test/metrics.spec.ts` → PASS; `npx -y pnpm@9.12.3 typecheck` y `npx -y pnpm@9.12.3 lint` desde la raíz → sin errores.
- [ ] **Step 5: Commit** `KAN-18 feat(worker): métrica de la cola por log`

### Task 2: Bucket de logs, flow logs y logs de acceso del ALB

**Files:**
- Create: `infra/terraform/modules/logs/main.tf`, `infra/terraform/modules/logs/tests/logs.tftest.hcl`
- Modify: `infra/terraform/modules/network/main.tf`, `infra/terraform/modules/edge/main.tf` (sólo `aws_lb.access_logs` y variable)
- Test: `infra/terraform/modules/network/tests/flow_logs.tftest.hcl`

**Interfaces:**
- `module "logs"`: variables `name`, `retention_days` (number), `deletion_protection` (bool). Outputs `bucket` (nombre; su valor depende de `aws_s3_bucket_policy`, con `depends_on`, para que nadie escriba antes de la política) y `bucket_arn`.
- Política del bucket: `PutObject` en `alb/*` para el principal de `data "aws_elb_service_account"`; `PutObject` en `vpc/*` y `cloudfront/*` para `delivery.logs.amazonaws.com` con `aws:SourceAccount`; `GetBucketAcl` para `delivery.logs.amazonaws.com`; deny sin TLS.
- `network`: variables `logs_bucket_arn` (string), `flow_logs_traffic_type` (default `"ALL"`); `aws_flow_log` a `"${var.logs_bucket_arn}/vpc/"`, `max_aggregation_interval = 600`.
- `edge`: variable `logs_bucket` (string); `aws_lb.this.access_logs { bucket = var.logs_bucket, prefix = "alb", enabled = true }`.

- [ ] **Step 1: Tests que fallan** (`command = apply` con `mock_provider "aws"`; usar `mock_data`/`override_data` para `aws_iam_policy_document`/`aws_elb_service_account` y defaults de `arn` válidos donde el provider valide ARNs):
  - logs: el bucket se llama `"${var.name}-logs"`; `aws_s3_bucket_public_access_block` con los cuatro flags en true; lifecycle con `expiration.days == var.retention_days`; cifrado `AES256`.
  - network: existe un `aws_flow_log` con `traffic_type == "ALL"`, `log_destination_type == "s3"` y `max_aggregation_interval == 600`.
- [ ] **Step 2:** `cd infra/terraform/modules/<m> && terraform init -backend=false && terraform test` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces. `force_destroy = !var.deletion_protection` en el bucket.
- [ ] **Step 4:** `terraform test` en `logs` y `network` → PASS; `terraform fmt -check -recursive infra/terraform` → limpio.
- [ ] **Step 5: Commit** `KAN-18 feat(infra): bucket de logs, flow logs y logs de acceso del ALB`

### Task 3: WAF y logs de CloudFront

**Files:**
- Modify: `infra/terraform/modules/edge/main.tf`
- Test: `infra/terraform/modules/edge/tests/waf.tftest.hcl`

**Interfaces:**
- `edge` variables: `logs_bucket_arn` (string), `waf_mode` (string, `"count"|"block"`, default `"count"`, con `validation`), `waf_rate_limit` (number, default 2000).
- Outputs nuevos: `app_distribution_id`, `web_acl_arn`.
- Logging v2 por distribución (provider `aws.us_east_1`): `aws_cloudwatch_log_delivery_source` (`log_type = "ACCESS_LOGS"`, `resource_arn` = ARN de la distribución), `aws_cloudwatch_log_delivery_destination` al bucket con prefijo `cloudfront/root/` o `cloudfront/app/`, y `aws_cloudwatch_log_delivery` con `record_fields` que **no** incluye `cs-uri-query`. Confirmar los argumentos exactos con la documentación del provider (Context7, `hashicorp/aws` 6.x) antes de escribirlos.

- [ ] **Step 1: Tests que fallan** (mocks como en Task 2; `variables` de edge con valores ficticios):
  - las dos distribuciones tienen `web_acl_id == aws_wafv2_web_acl.this.arn`;
  - la ACL tiene `scope == "CLOUDFRONT"` y las 5 reglas;
  - `run` con `waf_mode = "count"`: los grupos administrados usan `override_action { count {} }` y la regla de rate `action { count {} }`;
  - `run` con `waf_mode = "block"`: los grupos usan `override_action { none {} }`, el rate `block`, y en `AWSManagedRulesCommonRuleSet` existe `rule_action_override` `SizeRestrictions_BODY` → `count` (Review Focus 1);
  - `run` con `waf_mode = "otro"` → `expect_failures = [var.waf_mode]`;
  - ningún `aws_cloudwatch_log_delivery` tiene `cs-uri-query` en `record_fields` (Review Focus 5).
- [ ] **Step 2:** `terraform test` en `modules/edge` → FAIL.
- [ ] **Step 3: Implementar** con bloques `dynamic` para el modo; `visibility_config` con métricas y `sampled_requests_enabled = true` en la ACL y en cada regla.
- [ ] **Step 4:** `terraform test` → PASS; `terraform fmt -check -recursive infra/terraform`.
- [ ] **Step 5: Commit** `KAN-18 feat(infra): WAF y logs de CloudFront`

### Task 4: Alarmas por mail

**Files:**
- Create: `infra/terraform/modules/observability/main.tf`, `infra/terraform/modules/observability/tests/alarms.tftest.hcl`

**Interfaces:**
- Variables: `name`, `kms_key_arn`, `alarm_email`, `alb_arn_suffix`, `target_group_arn_suffix`, `distribution_ids` (map: `root`, `app`), `db_instance_id`, `db_allocated_storage_gb`, `db_connections_alarm_threshold`, `redis_cluster_ids` (list), `ecs_cluster_name`, `worker_log_group_name`, y un umbral por alarma con los defaults de Global Constraints.
- Recursos: `aws_sns_topic` `<name>-alarms` (`kms_master_key_id = var.kms_key_arn`), `aws_sns_topic_subscription` (`protocol = "email"`), `aws_sns_topic_policy` que permite `sns:Publish` a `events.amazonaws.com` con `aws:SourceArn` de la regla; `aws_cloudwatch_log_metric_filter` ×2 sobre `worker_log_group_name`, patrón `{ $.metric = "worker_queue" }`, namespace `"Nutreitor/${var.name}"`, métricas `QueueWaiting` (`$.waiting`) y `JobsFailedFinal` (`$.failed_final`); un `aws_cloudwatch_metric_alarm` por fila (Redis: uno por cluster id; CloudFront: uno por distribución, dimensión `Region = "Global"`); `aws_cloudwatch_event_rule` con prefijo `arn:aws:ecs:<region>:<account>:service/<cluster>/` en `resources` + `aws_cloudwatch_event_target` al topic.
- Output: `topic_arn`.
- Los nombres de alarma empiezan con `"${var.name}-"`.

- [ ] **Step 1: Tests que fallan:**
  - con `redis_cluster_ids = ["a","b"]` hay 13 alarmas: 5xx de la app, 5xx del ALB, lentitud, sin destinos sanos, 5xx de CloudFront ×2, CPU, conexiones, espacio, cola, jobs fallidos, y memoria de Redis ×2;
  - todas tienen `alarm_actions == ok_actions == [topic]` y `treat_missing_data == "notBreaching"` (Review Focus 2);
  - el umbral de `FreeStorageSpace` es `0.2 * db_allocated_storage_gb * 1073741824`;
  - la suscripción es `email` al valor de `alarm_email`;
  - los metric filters usan el patrón y el namespace de Interfaces.
- [ ] **Step 2:** `terraform test` en `modules/observability` → FAIL.
- [ ] **Step 3: Implementar.** Una `locals` con la tabla de alarmas y `for_each`, para no repetir recursos.
- [ ] **Step 4:** `terraform test` → PASS; `fmt -check`.
- [ ] **Step 5: Commit** `KAN-18 feat(infra): alarmas por mail`

### Task 5: Conectar todo en `stack` y en los entornos

**Files:**
- Modify: `infra/terraform/modules/stack/main.tf`, `modules/stack/variables.tf`, `modules/stack/outputs.tf`, `modules/data/main.tf` (outputs), `modules/ecs/main.tf` (outputs), `envs/staging/main.tf`, `envs/prod/main.tf`, `envs/staging/terraform.tfvars.example` (y el de prod si existe)

**Interfaces:**
- `data` outputs nuevos: `db_instance_id` (`aws_db_instance.this.identifier`), `redis_cluster_ids` (`aws_elasticache_replication_group.this.member_clusters`, como lista ordenada).
- `ecs` outputs nuevos: `log_group_names` (map por tarea).
- `stack`: llama a `module "logs"` y `module "observability"`; pasa `logs_bucket`/`logs_bucket_arn` a `network` y `edge`; suma a la política de `aws_kms_key.this` dos statements para `cloudwatch.amazonaws.com` y `events.amazonaws.com` (`kms:Decrypt`, `kms:GenerateDataKey*`). Variables nuevas: `alarm_email` (sin default), `waf_mode`, `access_logs_retention_days`, `db_connections_alarm_threshold`. Output nuevo: `alarms_topic_arn`.
- `envs`: staging `access_logs_retention_days = 30`, prod `365`; `db_connections_alarm_threshold` = 80 % del `max_connections` de la clase de cada entorno (fórmula de RDS para Postgres: `LEAST(DBInstanceClassMemory/9531392, 5000)`; anotar el cálculo en un comentario); `alarm_email = var.alarm_email` con la variable declarada en cada env y documentada en `terraform.tfvars.example` con un valor de ejemplo `alertas@example.com`.

- [ ] **Step 1:** `cd infra/terraform/envs/staging && terraform init -backend=false && terraform validate` → hoy pasa; después de cablear sin implementar algo, falla (sirve como red).
- [ ] **Step 2: Implementar** el cableado.
- [ ] **Step 3:** `terraform validate` en `envs/staging` y `envs/prod` → `Success!`; `terraform test` en `logs`, `network`, `edge`, `observability` → PASS; `terraform fmt -check -recursive infra/terraform` → limpio.
- [ ] **Step 4: Commit** `KAN-18 feat(infra): observabilidad en staging y prod`

### Task 6: Simulacro de restore

**Files:**
- Create: `packages/db/src/restore-check.ts`, `infra/scripts/restore-drill.sh`
- Test: `apps/api/test/restore-check.e2e.spec.ts`

**Interfaces:**
- `withHost(url: string, host: string): string` — cambia sólo el host de una URL de Postgres (conserva usuario, contraseña, puerto, base y query).
- `restoreCheck(ownerUrl: string): Promise<{ counts: Record<string, number>; latestAuditAt: string | null }>` — cuenta filas de `organizations`, `users`, `patients`, `meal_plans` y `audit_log`, y devuelve `max(created_at)` de `audit_log` en ISO.
- CLI (al final del archivo, como `create-platform-operator.ts`): lee `DATABASE_OWNER_URL` y `RESTORE_DB_HOST`, imprime una línea JSON con el resultado; sale con código 1 si falta alguna variable o si `organizations` da 0.
- `restore-drill.sh <staging|prod>`: lee `terraform output -json stack` de `infra/terraform/envs/<env>`; pide el `LatestRestorableTime` de la base; `restore-db-instance-to-point-in-time --use-latest-restorable-time` a `nutreitor-<env>-restore-<YYYYMMDDHHMM>` (misma subnet group y security group, `db.t4g.micro`, sin acceso público); espera `available`; corre la tarea `migrate` con override de comando `node /app/packages/db/dist/restore-check.js` y `RESTORE_DB_HOST`; espera la tarea y muestra su log; borra la instancia (`--skip-final-snapshot --delete-automated-backups`). Imprime `RPO` (inicio − LatestRestorableTime) y `RTO_restore` (inicio → chequeo OK). `trap` en `EXIT` borra la instancia si llegó a crearse (Review Focus 3). Con `DRY_RUN=1` imprime cada comando `aws` en vez de ejecutarlo y no espera.

- [ ] **Step 1: Test que falla** — `restore-check.e2e.spec.ts` (contra la base de prueba, como `create-platform-operator.e2e.spec.ts`): `withHost("postgresql://u:p@a:5432/n?sslmode=verify-full","b")` → `"postgresql://u:p@b:5432/n?sslmode=verify-full"`; `restoreCheck(DATABASE_OWNER_URL)` devuelve `counts.organizations >= 1` y las cinco claves.
- [ ] **Step 2:** `cd apps/api && npx vitest run test/restore-check.e2e.spec.ts` → FAIL.
- [ ] **Step 3: Implementar** `restore-check.ts` y el script (`set -euo pipefail`, chequea que existan `aws`, `jq` y `terraform`).
- [ ] **Step 4:** el test → PASS; `bash -n infra/scripts/restore-drill.sh`; `DRY_RUN=1` con una salida de `terraform output` simulada (variable `STACK_JSON` que el script acepta en lugar de llamar a terraform) imprime los comandos `restore-db-instance-to-point-in-time`, `run-task` y `delete-db-instance` en ese orden; typecheck y lint.
- [ ] **Step 5: Commit** `KAN-18 feat(infra): simulacro de restore con chequeo de datos`

### Task 7: Documentación

**Files:**
- Create: `docs/decisions/0056-observabilidad-y-recuperacion.md`, `docs/operations/runbook.md`, `docs/operations/restore-drill.md`
- Modify: `docs/architecture/infraestructura-aws.md`, `infra/terraform/README.md`, `ROADMAP.md` (local, ignorado por git)

- [ ] **Step 1: ADR 0056**: contexto (KAN-18, RPO/RTO acordados), decisión (SNS por mail, logs a S3, WAF en `count` con `SizeRestrictions_BODY` siempre en conteo, metric filter para la cola, simulacro por script), alternativas (herramienta externa, sólo uptime checks), consecuencias: costo estimado por entorno con la cuenta desglosada (WAF, alarmas, logs; precios on-demand de us-east-1 consultados en la página de precios de AWS, con fecha), que los logs del ALB guardan la query string y por eso el bucket es de acceso restringido con retención acotada, y que el ticket se cierra con la primera medición en staging.
- [ ] **Step 2: Runbook**: por cada alarma de la tabla, qué significa, qué mirar primero (Logs Insights del grupo del servicio, métricas) y qué hacer; confirmar la suscripción del mail; disparar una alarma de prueba (`aws cloudwatch set-alarm-state`); restaurar en serio (script + renombrar la instancia restaurada al identificador original después de renombrar la vieja, para no tocar secretos, + redeploy de los servicios); pérdida de Redis: leer `apps/worker/src/pipeline.ts` y documentar si los avisos `pending` se regeneran en el próximo `scan` (si no, anotarlo como deuda); pasar el WAF a `block` tras una semana sin falsos positivos en las muestras.
- [ ] **Step 3: `restore-drill.md`**: cómo correr el script y una tabla de mediciones (fecha, entorno, RPO, RTO, quién) vacía, lista para la primera corrida.
- [ ] **Step 4:** `infraestructura-aws.md` (sección de observabilidad con un `flowchart` Mermaid de alarmas → SNS → mail y logs → S3; "Qué falta" sin KAN-18 salvo la medición pendiente) y `infra/terraform/README.md` (variables nuevas, confirmar el mail tras el primer `apply`, correr el simulacro). ROADMAP: marcar lo hecho.
- [ ] **Step 5: Commit** `KAN-18 docs: ADR 0056, runbook y simulacro de restore`
