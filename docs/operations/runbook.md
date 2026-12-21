# Runbook de operación

Qué hacer cuando llega un mail de alarma, y cómo restaurar la base en serio. Las
decisiones detrás están en el ADR 0056; la infraestructura, en
[infraestructura-aws.md](../architecture/infraestructura-aws.md).

`<entorno>` es `nutreitor-staging` o `nutreitor-prod`. Todo en us-east-1.

## Primeros pasos después del apply

- **Confirmar la suscripción.** Después del primer `apply` con `alarm_email`, AWS manda
  un mail "AWS Notification - Subscription Confirmation". Hasta que no se confirma, no
  llega ninguna alarma.
- **Probar una alarma** sin romper nada:

  ```bash
  aws cloudwatch set-alarm-state --alarm-name <entorno>-alb-5xx \
    --state-value ALARM --state-reason "prueba del runbook"
  ```

  Llega un mail de ALARM y, en el próximo período (5 min), uno de OK.

## Dónde mirar

- **Logs de cada servicio:** CloudWatch → Logs Insights, grupo `/ecs/<entorno>/<servicio>`
  (`web`, `api`, `agents`, `worker`, `migrate`). Para errores de la API:

  ```
  fields @timestamp, @message
  | filter @message like /error|Error|5\d\d/
  | sort @timestamp desc
  | limit 50
  ```

- **Estado de los servicios:** ECS → Clusters → `<entorno>` → Services (tareas
  corriendo/deseadas, eventos del deploy).
- **Logs de acceso:** bucket `<entorno>-logs`, prefijos `alb/`, `cloudfront/root/`,
  `cloudfront/app/`; flow logs en `vpc/`. Los del ALB tienen la URL completa con query:
  no copiarlos fuera de la cuenta.
- **WAF:** WAF & Shield → Web ACLs (Global / CloudFront) → `<entorno>` → Sampled requests.

## Alarmas

| Alarma | Qué significa | Qué mirar primero | Qué hacer |
|---|---|---|---|
| `app-5xx` | La app devolvió más de 10 errores 5xx en 5 min, dos veces seguidas | Logs de `web` y `api` | Si empezó con un deploy, volver al `image_tag` anterior y `apply`. Si es la base o Redis, ver sus alarmas. |
| `alb-5xx` | El balanceador mismo devuelve 5xx: no hay tareas sanas o no responden a tiempo | ECS → servicio `web`, eventos | Ver `unhealthy-hosts`. Si las tareas reinician, mirar el log de arranque. |
| `latency` | p95 de respuesta > 2 s durante 15 min | Logs Insights de `api` (pedidos lentos), CPU de RDS | Si es la base, ver `db-cpu`. Si es CPU de los contenedores, subir `max` del servicio. |
| `unhealthy-hosts` | Alguna tarea de `web` no pasa el health check | ECS → `web` → tareas detenidas y su motivo | Si es un deploy nuevo, ECS vuelve solo a la versión anterior; si no, redeployar. |
| `cloudfront-5xx-root` / `-app` | Más del 5 % de errores 5xx en CloudFront durante 10 min | Si también suena `alb-5xx`, el problema está adentro | Si sólo suena esta: el origen S3 (landing) o un problema de AWS (Health Dashboard). |
| `db-cpu` | CPU de RDS > 80 % durante 15 min | Performance Insights / consultas lentas en logs de `api` | Corto plazo: subir la clase de la instancia. Después, el índice que falte. |
| `db-connections` | Más conexiones que el ~80 % del máximo de la clase | Cantidad de tareas corriendo × pool de cada servicio | Bajar el pool o el `max` de tareas; si se repite, es el momento del pooler (ADR 0047). |
| `db-storage` | Queda menos del 20 % del disco asignado | Qué tabla creció (`pg_total_relation_size`) | RDS autoescala hasta `db_max_allocated_storage_gb`; si está cerca del tope, subirlo. |
| `redis-memory-*` | Memoria de Redis > 80 % durante 10 min | Tamaño de la cola (`queue-waiting`) | Si la cola está trabada, ver el worker. Si no, subir `redis_node_type`. |
| `queue-waiting` | Más de 100 avisos esperando durante 15 min | Logs del `worker` | Si el worker está caído o falla al mandar mails, arreglar eso: la cola se vacía sola. |
| `jobs-failed` | Algún aviso falló después de todos los reintentos en la última hora | Logs del `worker`, tabla `notifications` con `status = 'failed'` | Ver el error. Con el proveedor de mail caído, esperar y reintentar a mano los que importen. |
| EventBridge: deploy fallido | Un deploy de ECS falló o las tareas no logran arrancar | ECS → servicio → Deployments y eventos | Revisar imagen, secretos y health check; volver al `image_tag` anterior. |

## Restaurar en serio

Para un error que rompió datos (o una base perdida). El simulacro ([restore-drill.md](restore-drill.md))
practica la primera mitad.

1. **Restaurar** a una instancia nueva con la clase, la red y los parámetros del
   entorno (no `micro`):

   ```bash
   aws rds restore-db-instance-to-point-in-time \
     --source-db-instance-identifier <entorno> \
     --target-db-instance-identifier <entorno>-restored \
     --restore-time <ISO, antes del error> \
     --db-instance-class <clase del entorno> \
     --db-parameter-group-name <entorno>-pg17 \
     --db-subnet-group-name <la de la original> \
     --vpc-security-group-ids <el de la original> --no-publicly-accessible
   # sólo prod: --multi-az --deletion-protection
   aws rds wait db-instance-available --db-instance-identifier <entorno>-restored
   ```

   El waiter se rinde a los 30 minutos: si todavía está `creating`, volver a correrlo.
2. **Escalar a cero** `web`, `api`, `agents` y `worker`
   (`aws ecs update-service --desired-count 0`) para que nadie escriba en la vieja.
3. **Renombrar la vieja** (`--new-db-instance-identifier <entorno>-old --apply-immediately`)
   y después **la restaurada al identificador original**. El endpoint de RDS se arma
   con el identificador, así que los secretos con la URL de la base siguen sirviendo
   sin tocarlos.
4. **Terraform, siempre y antes de cualquier `apply`:** el state sigue apuntando a la
   instancia vieja por su id interno (`db-…`), así que un `apply` le devolvería el
   nombre original a `<entorno>-old`. Pasar el state a la restaurada:

   ```bash
   terraform state rm module.stack.module.data.aws_db_instance.this
   terraform import module.stack.module.data.aws_db_instance.this <entorno>
   terraform plan   # no tiene que reemplazar ni renombrar la base
   ```

5. **Volver a escalar** los servicios (`update-service` con el `desired` de siempre, o
   `apply` si el plan quedó limpio) y verificar la app.
6. Cuando todo ande, borrar `<entorno>-old` (en prod tiene protección contra borrado:
   sacarla primero).

Es el procedimiento menos ensayado de este runbook: la primera vez, hacerlo en staging
y corregir lo que haga falta acá.

### Si se pierde Redis

Redis no tiene backups (guarda contadores y la cola). Al perderlo se resetean los
límites de intentos de login (no pasa nada) y se pierden los avisos encolados.
**Deuda:** esos avisos quedan `pending` en `notifications` y el próximo escaneo del
worker no los vuelve a encolar, porque el UNIQUE `notifications_once` los da por
registrados. Hasta que haya un re-encolado de `pending` viejos, la salida es marcarlos
`failed` (o reenviarlos a mano si importan):

```sql
select kind, count(*) from notifications
where status = 'pending' and created_at < now() - interval '15 minutes'
group by kind;
```

## Pasar el WAF a bloquear

El WAF arranca en `count`. Después de una semana:

1. Mirar Sampled requests y las métricas por regla de la ACL: qué pedidos habría
   bloqueado cada regla.
2. Si alguno es tráfico legítimo, sumar una excepción (`rule_action_override` a `count`
   para esa regla, como `SizeRestrictions_BODY`).
3. Sin falsos positivos: `waf_mode = "block"` en el entorno y `apply`.
