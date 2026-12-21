# Infraestructura (Terraform)

Topología de producción de Nutreitor en AWS.

**Estado (2026-11-06):** staging desplegado en us-east-1 (cuenta `mascherano`). Prod
todavía no tiene cuenta. Las decisiones están en los ADR
[0046](../../docs/decisions/0046-region-de-produccion.md) (región) y
[0047](../../docs/decisions/0047-infraestructura-como-codigo-terraform.md) (IaC).
La explicación completa (qué hace cada módulo, seguridad, secretos y tamaños) está en
[`docs/architecture/infraestructura-aws.md`](../../docs/architecture/infraestructura-aws.md).

```
bootstrap/        bucket del state + rol de deploy por OIDC (una vez por cuenta)
modules/
  stack/          un entorno completo: KMS, security groups, secretos y los módulos de abajo
  network/        VPC en 2 AZ: subnets públicas, privadas y de datos; NAT; endpoint de S3
  data/           RDS Postgres 17 y ElastiCache Redis 7
  edge/           ACM, ALB, CloudFront (raíz y *.dominio), landing en S3, Route 53
  ecs/            cluster, ECR, logs, IAM y servicios (web, api, agents, worker) + migrate
  logs/           bucket de logs de acceso y de red (ALB, CloudFront, flow logs)
  observability/  alarmas de CloudWatch y EventBridge → SNS → mail
envs/
  staging/        staging.nutreitor.com, chico (Spot, single-AZ)
  prod/           nutreitor.com, Multi-AZ y autoscaling
```

```mermaid
flowchart LR
  user((Usuario)) --> cf1[CloudFront<br/>nutreitor.com]
  user --> cf2[CloudFront<br/>*.nutreitor.com]
  cf1 -->|/| s3[(S3 landing)]
  cf1 -->|/registro /plataforma /api ...| alb
  cf2 --> alb[ALB<br/>sólo CloudFront]
  subgraph vpc [VPC us-east-1 · subnets privadas]
    alb --> web[web]
    web -->|api:3001| api[api]
    api -->|agents:8000| agents[agents]
    worker[worker]
    migrate[[migrate one-off]]
  end
  subgraph datos [subnets de datos]
    rds[(RDS Postgres 17)]
    redis[(Redis 7)]
  end
  api --> rds & redis
  worker --> rds & redis
  agents --> rds
  migrate --> rds
  agents -.->|Bedrock, apagado por defecto| bedrock[(Bedrock us-east-1)]
```

## Requisitos

- Terraform ≥ 1.11 (CI usa 1.14.9): los secretos usan recursos *ephemeral* y
  argumentos *write-only*, que no quedan en el state.
- Una cuenta AWS por entorno y credenciales de administrador para el bootstrap.
- El dominio `nutreitor.com` con su hosted zone en la cuenta de prod.

## Primer despliegue de un entorno

1. **Bootstrap de la cuenta** (crea `nutreitor-<env>-tfstate` y `nutreitor-<env>-deploy`):

   ```bash
   cd infra/terraform/bootstrap
   terraform init
   terraform apply -var env=staging -var account_id=<cuenta>
   ```

   **Roles vinculados a servicios.** En una cuenta nueva, el primer apply del entorno
   crea al vuelo los roles vinculados de ECS y ElastiCache y los usa antes de que IAM
   termine de propagarlos: ECS falla con `Service Linked Role is not ready` y
   ElastiCache con `InvalidCredentialsException`. Para evitarlo, crearlos en el
   bootstrap:

   ```bash
   aws iam get-role --role-name AWSServiceRoleForECS          # ¿ya existe?
   aws iam get-role --role-name AWSServiceRoleForElastiCache
   terraform apply -var env=staging -var account_id=<cuenta> -var create_service_linked_roles=true
   ```

   Sólo si no existen: si ya están (como en `mascherano`), dejar la variable en
   `false`, porque crearlos de nuevo falla. Si el apply del entorno igual tropieza
   con estos errores, alcanza con esperar un minuto y repetirlo.

   El state del bootstrap queda local. Para moverlo al bucket que acaba de crear,
   agregá un bloque `backend "s3" {}` y corré
   `terraform init -migrate-state -backend-config=../envs/staging/backend.hcl`
   con `key = "nutreitor/bootstrap.tfstate"`.

2. **DNS de staging**: crear la hosted zone `staging.nutreitor.com` en la cuenta de
   staging y delegarla con un registro NS en la zona de prod.

3. **Imágenes**: crear primero sólo los repositorios de ECR y subir las imágenes
   (`api`, `web`, `worker`, `agents`) con el tag del commit; si no, los servicios no
   tienen qué arrancar:

   ```bash
   terraform apply -target=module.stack.module.ecs.aws_ecr_repository.this
   ```

4. **Apply del entorno**:

   ```bash
   cd infra/terraform/envs/staging
   cp terraform.tfvars.example terraform.tfvars   # cuenta, zona y tag
   terraform init -backend-config=backend.hcl
   terraform plan -out=staging.tfplan
   terraform apply staging.tfplan
   ```

   Los servicios se crean en orden (agents, api y después web y worker) para que
   cada cliente encuentre su servidor en Service Connect al arrancar. Si igual
   alguno queda fallando con `getaddrinfo ENOTFOUND api` (o `agents`), redeployarlo:

   ```bash
   aws ecs update-service --cluster nutreitor-staging --service web --force-new-deployment
   ```

5. **Migración** (también después de cada deploy con migraciones nuevas):

   ```bash
   aws ecs run-task --cluster nutreitor-staging --launch-type FARGATE \
     --task-definition nutreitor-staging-migrate \
     --network-configuration "awsvpcConfiguration={subnets=[...],securityGroups=[...]}"
   ```

   Las subnets y el security group salen de `terraform output stack`
   (`migrate_network`). La tarea migra con el rol owner y después fija la contraseña
   de `nutreitor_app`, `nutreitor_control`, `nutreitor_worker` y `nutreitor_agents`
   desde sus secretos.

6. **Primer operador de plataforma**, una vez por entorno, con la tarea de migración y
   otro comando. El seed no corre acá, así que sin este paso nadie puede entrar a la
   consola:

   ```bash
   aws ecs run-task --cluster nutreitor-staging --launch-type FARGATE \
     --task-definition nutreitor-staging-migrate \
     --network-configuration "awsvpcConfiguration={subnets=[...],securityGroups=[...]}" \
     --overrides '{"containerOverrides":[{"name":"migrate",
       "command":["node","/app/packages/db/dist/create-platform-operator.js"],
       "environment":[{"name":"OPERATOR_EMAIL","value":"<email>"},{"name":"OPERATOR_NAME","value":"<nombre>"}]}]}'
   ```

   No lleva contraseña: el operador elige la suya en `/olvide`, desde el dominio raíz.
   Mientras el mail no use SES, el link sale en los logs de la API en CloudWatch.

7. **Landing**: `pnpm --filter @nutreitor/site build`, subir `apps/site/dist` al
   bucket (`site_bucket`) e invalidar la distribución (`site_distribution_id`).

## Operación

- **Deploy de una versión**: cambiar `image_tag` y hacer `apply`. ECS despliega con
  rollback automático si la versión nueva no queda sana.
- **Rotar las contraseñas de la base**: subir `credentials_version` y hacer `apply`;
  después correr la migración y redeployar los servicios
  (`aws ecs update-service --force-new-deployment`).
- **Rotar los secretos de la app** (JWT, edge, agents): subir `app_secrets_version`,
  hacer `apply` y redeployar. Rotar el JWT cierra todas las sesiones.
- **Activar Bedrock** (KAN-52, con el BAA y el consentimiento): `bedrock_enabled = true`
  y `bedrock_model_ids` con los modelos permitidos.
- **Activar SES** (KAN-17): `mail_provider = "ses"` y `ses_identity_arns`.
- **Alarmas** (ADR 0056): `alarm_email` va en `terraform.tfvars`. Después del primer
  `apply`, confirmar el mail de suscripción de AWS: sin eso no llega ninguna alarma.
  Probar con `aws cloudwatch set-alarm-state` (ver el
  [runbook](../../docs/operations/runbook.md)).
- **WAF**: arranca en `waf_mode = "count"`; pasar a `"block"` después de una semana sin
  falsos positivos.
- **Simulacro de restore**: `infra/scripts/restore-drill.sh <staging|prod>` (con
  `DRY_RUN=1` imprime los comandos). Anotar el resultado en
  [restore-drill.md](../../docs/operations/restore-drill.md).
- **Tests de los módulos**: `terraform -chdir=modules/<módulo> test` (providers
  simulados, no tocan AWS; corren en CI).

## Pendiente antes de prod

- Aplicar la observabilidad (KAN-18) y medir el primer simulacro de restore.
- Pipeline de deploy desde GitHub Actions (KAN-89).
