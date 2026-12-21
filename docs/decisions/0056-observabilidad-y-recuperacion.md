# 0056 — Observabilidad, WAF y restore probado

- **Estado**: aceptada
- **Fecha**: 2026-12-21
- **Jira**: KAN-18

## Contexto

Staging corre en AWS desde noviembre (ADR 0047, 0048), pero nadie se entera si algo
se cae salvo que un usuario avise. No hay logs de acceso del borde ni de la red, nada
frena a un bot que pruebe contraseñas o inyecte SQL antes de llegar a los
contenedores, y los backups de RDS nunca se restauraron.

Con los socios acordamos dos objetivos de recuperación para prod: **RPO ≤ 5 minutos**
(lo máximo de datos que aceptamos perder) y **RTO ≤ 1 hora** (cuánto puede tardar
volver a estar arriba). El presupuesto es chico: unos US$ 15 por mes por entorno.

## Opciones consideradas

1. **Todo nativo de AWS, en el mismo Terraform.** Alarmas de CloudWatch y una regla de
   EventBridge hacia un topic de SNS con suscripción por mail; logs de acceso a un
   bucket de S3; WAF administrado en CloudFront; un script que restaura y mide.
2. **Una herramienta externa** (Datadog, Grafana Cloud, Better Stack). Tableros más
   lindos, pero cobra por host o por GB, saca los logs (con datos de salud
   posibles) fuera de AWS y suma otra cuenta que administrar.
3. **Sólo chequeos de uptime** desde afuera. Barato, pero sólo avisa cuando todo ya se
   cayó: no ve la cola del worker trabada, la base sin disco ni un deploy que no
   levanta.

## Decisión

La opción 1.

- **Alarmas por mail.** Un topic SNS `<entorno>-alarms`, cifrado con la llave KMS del
  entorno, con una suscripción `email`. Las alarmas mandan mail al dispararse y al
  volver a OK. Todas usan `treat_missing_data = notBreaching`: sin tráfico (staging de
  noche) no hay alarma. La tabla de alarmas y qué hacer con cada una está en el
  [runbook](../operations/runbook.md).
- **Servicio que no levanta.** Una regla de EventBridge sobre los eventos de ECS
  `SERVICE_DEPLOYMENT_FAILED` y `SERVICE_TASK_START_IMPAIRED` del cluster del entorno,
  al mismo topic.
- **Métricas del worker por log.** El worker escribe cada minuto una línea JSON
  (`{"metric":"worker_queue",…}`) y dos metric filters la convierten en `QueueWaiting`
  y `JobsFailedFinal`. Descartamos el Embedded Metric Format porque el driver
  `awslogs` de ECS no garantiza la extracción, y llamar a `PutMetricData` desde el
  código le sumaba un permiso y una dependencia al worker.
- **Logs de acceso y de red a S3.** Un bucket `<entorno>-logs` privado, SSE-S3, con
  vencimiento (30 días en staging, 365 en prod) y prefijos `alb/`, `cloudfront/root/`,
  `cloudfront/app/` y `vpc/`. Flow logs de la VPC con tráfico `ALL` y agregación de
  10 minutos.
- **WAF en CloudFront.** Una ACL para las dos distribuciones con las reglas
  administradas de AWS (reputación de IPs, Common, KnownBadInputs, SQLi) y un límite de
  2000 pedidos por IP cada 5 minutos. Arranca en `count` para calibrar y pasa a
  `block` después de una semana sin falsos positivos. `SizeRestrictions_BODY` queda
  siempre contando: corta los cuerpos de más de 8 KB y la foto de comida (KAN-110)
  sube hasta 3 MB.
- **Restore probado.** [`infra/scripts/restore-drill.sh`](../../infra/scripts/restore-drill.sh)
  restaura la base al último punto posible en una instancia aparte, corre un chequeo de
  datos en la tarea `migrate` (`packages/db/src/restore-check.ts`, que sólo cuenta
  filas), mide RPO y RTO y borra la instancia. Ver
  [restore-drill.md](../operations/restore-drill.md).

## Consecuencias

- **Datos de salud en los logs.** Los logs de CloudFront (logging v2) se configuran
  sin `cs-uri-query`, `cs(Cookie)` ni `cs(Referer)`: la búsqueda de pacientes va por
  query string y el referer de una página de la app la repite. **Los logs del ALB no
  permiten elegir campos y guardan la URL completa con su query.** Por eso el bucket no
  tiene acceso público, sólo lo leen roles de la cuenta, y los logs vencen solos. Si
  algún día hace falta compartir logs, hay que anonimizarlos antes.
- **Costo estimado por entorno, ~US$ 13–15 por mes** con el tráfico de hoy (precios de
  lista de us-east-1 a diciembre de 2026; confirmar en la calculadora de AWS antes del
  primer apply en prod):

  | Qué | Cuenta | US$/mes |
  |---|---|---|
  | WAF | ACL US$ 5 + 5 reglas × US$ 1 + US$ 0,60 por millón de pedidos | ~10,5 |
  | Alarmas | 13 × US$ 0,10 | 1,30 |
  | Métricas propias | 2 × US$ 0,30 | 0,60 |
  | Logs a S3 (ALB, CloudFront v2, flow logs) | entrega US$ 0,25/GB + guardado; pocos GB por mes | < 1 |
  | SNS por mail | los primeros 1000 mails son gratis | 0 |

  Si no cierra, recortar primero los flow logs a `REJECT` y después la retención de
  prod.
- **Lo que no cubre:** no hay tablero ni trazas distribuidas, y las alarmas llegan a un
  solo mail. Cuando haya guardias, se suma otra suscripción al mismo topic.
- **Redis no tiene backups** (`snapshot_retention_limit = 0`, a propósito: guarda
  contadores y la cola). Si se pierde, los avisos que estaban encolados quedan
  `pending` en la base y el próximo escaneo no los vuelve a encolar (el UNIQUE de
  `notifications` los da por registrados). Queda como deuda en el runbook.
- **El ticket se cierra con la primera medición real en staging** (RPO y RTO en la
  tabla de restore-drill.md), no con el merge.
