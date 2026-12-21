# KAN-18 — Backups con restore probado y observabilidad

- **Jira**: KAN-18 (Gap 1 · Despliegue productivo, KAN-5)
- **Fecha**: 2026-12-21
- **Estado**: aprobado por la usuaria (RPO 5 min, RTO 1 h; alarmas por mail)

## Para qué

Antes de cargar pacientes reales, la plataforma tiene que poder **volver** si se pierde la
base y tiene que **avisar sola** cuando algo anda mal, dejando rastro de quién entra y con
una protección básica contra ataques. Es el piso operativo para pasar de staging a prod.

**Aceptación del ticket:** restore documentado con tiempo medido (RTO/RPO) y alarmas
notificando.

## Objetivos

1. **Recuperación medida.** Objetivos acordados: **RPO ≤ 5 min** (lo que da el PITR de
   RDS) y **RTO ≤ 1 h** (de "se perdió la base" a "la app escribe de nuevo").
2. **Alarmas por mail** a una dirección que se carga como variable, con aviso de
   disparo y de vuelta a la normalidad.
3. **Rastro:** logs de acceso del ALB y de CloudFront, y VPC flow logs.
4. **WAF** en las dos distribuciones de CloudFront.
5. **Runbook** de incidentes: qué hacer ante cada alarma y cómo restaurar.

## No objetivos

- Slack, PagerDuty u otros canales (decisión: mail).
- Dashboards de CloudWatch, trazas distribuidas, APM.
- Snapshots de Redis: sigue efímero (contadores y jobs reintentables). Sí se documenta
  qué pasa si se pierde (ver Runbook).
- Logging completo del WAF (cuesta por GB): alcanzan las métricas y las muestras de
  pedidos que guarda WAF.
- Pipeline de deploy (KAN-89), SES (KAN-17), Bedrock (KAN-52).

## Anti-objetivos

- **Bloquear usuarios legítimos.** El WAF arranca contando, no bloqueando.
- **Alarmas ruidosas.** Una alarma que suena por nada enseña a ignorarlas: umbrales con
  ventanas de varios minutos y sin alarmar por datos faltantes.
- **Datos de salud en los logs nuevos.** Los logs de acceso guardan URL, IP y estado,
  no cuerpos. Las URLs de la API llevan ids, no datos clínicos; se verifica.
- **Mails o secretos en el repo.** La dirección va en `terraform.tfvars` (ignorado).

## Restricciones

- Terraform ≥ 1.11, provider `hashicorp/aws ~> 6.0`, estructura de `infra/terraform`
  (ADR 0047): staging y prod llaman a `modules/stack` con tamaños distintos.
- Región us-east-1 (ADR 0048). El WAF de CloudFront usa scope `CLOUDFRONT`, que vive en
  us-east-1 (el provider `aws.us_east_1` ya existe).
- Llave KMS del entorno (`modules/stack`) para cifrar lo que lo admita.
- Sin credenciales de AWS válidas en esta máquina: todo se verifica con
  `terraform fmt`, `validate` y **`terraform test` con `mock_provider`**; el `plan`
  real, el `apply` y el simulacro de restore se corren cuando haya acceso a la cuenta
  `mascherano` (staging).
- Costo objetivo: del orden de **US$ 15/mes por entorno** (a confirmar con la
  calculadora de AWS en el ADR).

## Enfoques considerados

1. **Todo en CloudWatch + SNS + WAF nativo, en Terraform (elegido).** Alarmas de
   CloudWatch a un topic SNS con suscripción por mail; logs a S3; WAF con reglas
   administradas de AWS. Usa lo que ya hay, sin servicios ni cuentas nuevas, y queda
   en el mismo código que el resto.
2. **Herramienta externa (Grafana Cloud, Datadog, Better Stack).** Mejores paneles y
   avisos, pero suma un proveedor más que procesa metadatos de un producto de salud,
   otra cuenta y otro costo, para un equipo de dos personas sin tráfico real todavía.
3. **Uptime checks externos solamente** (un ping cada minuto). Muy barato, pero no ve la
   base, Redis ni la cola, y no cumple el ticket.

La usuaria aprobó el enfoque 1.

## Diseño

### Alarmas (nuevo `modules/observability`, llamado desde `modules/stack`)

- **Topic SNS** `<name>-alarms`, cifrado con la llave KMS del entorno (la política de la
  llave suma a `cloudwatch.amazonaws.com` y `events.amazonaws.com`, que la necesitan
  para publicar), con una suscripción `email` a `var.alarm_email`. AWS manda un mail de
  confirmación una vez; hasta confirmarlo no llega nada (va en el runbook).
- Cada alarma tiene `alarm_actions` y `ok_actions` al topic y
  `treat_missing_data = "notBreaching"`.
- **Alarmas** (umbrales como variables con estos valores por defecto):

| Alarma | Métrica | Dispara si |
|---|---|---|
| Errores 5xx de la app | ALB `HTTPCode_Target_5XX_Count` | > 10 en 5 min, 2 períodos seguidos |
| Errores 5xx del ALB | ALB `HTTPCode_ELB_5XX_Count` | > 10 en 5 min |
| Lentitud | ALB `TargetResponseTime` p95 | > 2 s, 3 períodos de 5 min |
| Web sin destinos sanos | ALB `UnHealthyHostCount` (target group web) | > 0 durante 5 min |
| 5xx en CloudFront | `5xxErrorRate` de cada distribución | > 5 % durante 10 min |
| CPU de la base | RDS `CPUUtilization` | > 80 % durante 15 min |
| Conexiones de la base | RDS `DatabaseConnections` | > 80 % del máximo de la clase (variable) |
| Espacio de la base | RDS `FreeStorageSpace` | < 20 % del almacenamiento asignado |
| Memoria de Redis | ElastiCache `DatabaseMemoryUsagePercentage` | > 80 % durante 10 min |
| Cola del worker | métrica propia `Nutreitor/Worker` `QueueWaiting` | > 100 durante 15 min |
| Jobs fallidos | métrica propia `QueueFailed` | sube en la última hora |
| Servicio que no levanta | EventBridge: `ECS Deployment State Change` = `SERVICE_DEPLOYMENT_FAILED`, y `ECS Service Action` con `SERVICE_TASK_START_IMPAIRED` | cualquier evento del cluster |

  El "servicio que no levanta" va por EventBridge y no por `RunningTaskCount` porque esa
  métrica exige Container Insights, que staging tiene apagado.

### Métrica de la cola del worker (`apps/worker`)

El worker publica cada 60 s una línea JSON en su log con los conteos de la cola
`notifications` de BullMQ (`waiting`, `delayed`, `active`) y los fallos finales desde la
última línea. Un **metric filter** de CloudWatch sobre `/ecs/<name>/worker` la convierte
en métricas `QueueWaiting` y `JobsFailedFinal`, namespace `Nutreitor/<name>`. Sin SDK
nuevo. (Se descartó Embedded Metric Format: el driver `awslogs` de Fargate no garantiza
la extracción.) Si falla
la lectura de Redis, la línea no se emite (la alarma no dispara por datos faltantes; la
caída de Redis la cubre su propia alarma y los errores de la app).

### Logs de acceso y flow logs (bucket de logs por entorno)

- Un bucket S3 `<name>-logs` con bloqueo de acceso público, versión de objetos apagada,
  **lifecycle** que borra a los `var.access_logs_retention_days` (por defecto 30 en
  staging, 365 en prod) y cifrado SSE-S3 (los logs de acceso del ALB no admiten KMS).
- **ALB**: `access_logs` del `aws_lb` al prefijo `alb/`, con la política de bucket que
  exige el servicio de logs de ELB.
- **CloudFront**: logging estándar de las dos distribuciones a `cloudfront/root/` y
  `cloudfront/app/`. El método (logging v2 por CloudWatch log delivery o el legacy con
  ACL) lo elige el builder; se prefiere v2 si el provider lo soporta sin ACLs.
- **VPC flow logs**: tráfico `ALL` de la VPC al prefijo `vpc/`, en formato por defecto,
  agregación de 10 min.

### WAF (en `modules/edge`)

- Un `aws_wafv2_web_acl` con scope `CLOUDFRONT` (provider `aws.us_east_1`), asociado a
  **las dos** distribuciones por `web_acl_id`. Una sola ACL por entorno.
- Reglas, en orden: `AWSManagedRulesAmazonIpReputationList`,
  `AWSManagedRulesCommonRuleSet`, `AWSManagedRulesKnownBadInputsRuleSet`,
  `AWSManagedRulesSQLiRuleSet`, y una regla de límite por IP (por defecto 2000 pedidos
  cada 5 min, variable).
- `var.waf_mode = "count" | "block"`, por defecto `count`: en `count` todas las reglas
  van con override a contar. Se pasa a `block` después de una semana sin falsos
  positivos (en el runbook). Las reglas administradas que rompan subidas legítimas (por
  ejemplo `SizeRestrictions_BODY` con la foto de comida, hasta 3 MB) se excluyen
  explícitamente.
- Métricas de CloudWatch y muestras de pedidos activadas.

### Simulacro de restore

- Script `infra/scripts/restore-drill.sh <env>` con la CLI de AWS:
  1. Restaura con PITR (`restore-db-instance-to-point-in-time --use-latest-restorable-time`)
     a una instancia nueva `<name>-restore-<fecha>` en la misma subnet group y security
     group, clase chica.
  2. Mide el tiempo hasta `available`.
  3. Verifica los datos con la tarea `migrate` de ECS apuntada a la instancia nueva y un
     comando de chequeo (nuevo `packages/db/src/restore-check.ts`): conteo de filas de
     tablas clave y el `created_at` más reciente, para calcular el RPO real.
  4. Borra la instancia restaurada (sin snapshot final).
  5. Imprime RTO y RPO medidos.
- El resultado de cada simulacro se anota en `docs/operations/restore-drill.md`
  (fecha, entorno, tiempos). El primero se corre en staging cuando haya credenciales; el
  ticket se cierra con esa medición.
- **RTO completo** = restaurar + cambiar `DATABASE_*` de los servicios a la instancia
  nueva (o renombrarla) + redeploy. El runbook describe el camino elegido; el builder
  decide entre renombrar la instancia (sin cambiar secretos) o apuntar los secretos.

### Runbook (`docs/operations/runbook.md`)

Por cada alarma: qué significa, qué mirar primero (consultas a CloudWatch Logs, métricas)
y qué hacer. Más:
- confirmar la suscripción del mail después del primer `apply`;
- restaurar la base (con el script y el paso de reapuntar la app);
- qué pasa si se pierde Redis: se pierden contadores de rate-limit (inofensivo) y la cola;
  verificar si los avisos `pending` se reencolan solos (el builder lo comprueba en el
  código del worker y lo documenta; si no se reencolan, se anota como deuda, no se
  arregla acá);
- pasar el WAF de `count` a `block`.

### Variables nuevas en `modules/stack` y `envs/*`

`alarm_email` (string, sin default, en `terraform.tfvars`), `waf_mode` (default
`"count"`), `access_logs_retention_days`, y los umbrales de las alarmas con los defaults de
la tabla. `terraform.tfvars.example` documenta `alarm_email`.

## Verificación

- `terraform fmt -check -recursive` y `terraform validate` en `envs/staging` y `envs/prod`
  (con `-backend=false`).
- `terraform test` con `mock_provider "aws"` en `modules/stack` (o en los módulos nuevos):
  que existan las alarmas de la tabla con el topic como acción, que el WAF esté asociado a
  las dos distribuciones y en modo `count` por defecto, que el bucket de logs tenga
  lifecycle y bloqueo público, y que haya flow logs.
- Worker: test de vitest de la función que arma la línea EMF.
- Con credenciales (fuera de esta máquina hoy): `terraform plan` de staging sin cambios
  inesperados, `apply`, confirmar el mail, disparar una alarma de prueba
  (`aws cloudwatch set-alarm-state`) y correr el simulacro de restore.

## Documentación

- **ADR 0056** — Observabilidad y recuperación: alarmas por mail vía SNS, logs a S3, WAF
  en modo conteo, RPO/RTO acordados, costo estimado.
- `docs/architecture/infraestructura-aws.md`: sección nueva y "Qué falta" actualizado.
- `infra/terraform/README.md`: variables nuevas y pasos post-apply (confirmar mail).
- `docs/operations/runbook.md` y `docs/operations/restore-drill.md` (nuevos).

## Decisiones tomadas después de la revisión del diseño (llamadas de Claude)

1. **Quién corre el simulacro:** una persona con las credenciales del rol de deploy
   (`nutreitor-<env>-deploy`, que tiene `AdministratorAccess`) o de administrador. No se
   toca `bootstrap/`. La instancia restaurada hereda la llave KMS y se crea en la misma
   subnet group y security group de la base.
2. **Cómo el chequeo llega a la instancia restaurada:** las `DATABASE_*` de la tarea
   `migrate` vienen de secretos y no se pisan con `--overrides`. `restore-check.ts` lee
   `DATABASE_OWNER_URL` (del secreto) y reemplaza el host por `RESTORE_DB_HOST`, que sí
   se pasa como override de entorno. No cambia el módulo `ecs`.
3. **Entorno de la métrica:** no hace falta una variable nueva en el worker; el
   namespace del metric filter lleva el nombre del entorno (`Nutreitor/<name>`).
4. **Jobs fallidos:** el conteo `failed` de BullMQ es acumulado (los fallidos se borran a
   los 7 días, `removeOnFail`). En su lugar, el worker cuenta los fallos **finales** (el
   último intento, que ya detecta en `main.ts`) y publica `JobsFailedFinal` como suma
   desde la última emisión. La alarma dispara si la suma en 1 h es > 0.
5. **Logs de CloudFront:** logging v2 (entrega de logs de CloudWatch a S3, provider
   `aws.us_east_1`). El bucket de logs vive en us-east-1 (ADR 0048); si la región
   cambiara, este punto se revisa con ella. SSE-S3 alcanza: no hay una política de la
   cuenta que exija KMS en los buckets.
6. **Validar prod sin cuenta:** `terraform validate` no necesita valores de variables;
   `terraform test` pasa valores ficticios en sus bloques `run`. `alarm_email` sigue sin
   default.
7. **Espacio de la base:** el umbral es el 20 % de `db_allocated_storage_gb` (aviso
   temprano, antes de que el autoscaling de storage actúe al 10 % libre). Se documenta
   que, si el storage creció por autoscaling, el umbral sigue siendo el del tamaño
   inicial.
8. **Conexiones:** variable `db_connections_alarm_threshold` sin default en el módulo y
   con valor en cada `envs/*`: el 80 % del `max_connections` que da la clase de cada
   entorno (el builder lo calcula con la fórmula de RDS para Postgres y lo anota).
9. **WAF y subidas:** WAF en CloudFront inspecciona sólo los primeros KB del cuerpo y
   `SizeRestrictions_BODY` marca cuerpos de más de 8 KB, así que rompería la foto de
   comida (`/api/portal/me/food-photo`) y cualquier JSON grande. Esa regla queda en
   `count` siempre (override), también con `waf_mode = "block"`: el tamaño lo limita la
   API (3 MB). Las demás exclusiones salen de la semana en `count`, mirando las muestras.
10. **Si el costo no cierra:** primero se recortan los flow logs (de `ALL` a `REJECT`),
    después la retención de logs de prod; el WAF se mantiene.

## Lo que queda al builder

- Método de logging de CloudFront (v2 o legacy).
- Renombrar la instancia restaurada vs. reapuntar secretos en el runbook.
- Clase de instancia del simulacro y el nombre exacto de las tablas del chequeo.
- Si las alarmas viven en un módulo nuevo o dentro de `stack` (se prefiere módulo nuevo).
