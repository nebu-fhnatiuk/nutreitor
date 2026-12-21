# Alarmas por mail (KAN-18, ADR 0056): un topic SNS cifrado, una suscripción de
# mail, las alarmas de CloudWatch y una regla de EventBridge para el servicio que
# no levanta. Sin datos no hay alarma (staging de noche, worker sin emitir).

terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
}

variable "name" {
  type = string
}

variable "kms_key_arn" {
  description = "Llave KMS del entorno: cifra el topic."
  type        = string
}

variable "alarm_email" {
  description = "Dirección que recibe las alarmas. Va en terraform.tfvars, nunca en el repo."
  type        = string
}

variable "alb_arn_suffix" {
  type = string
}

variable "target_group_arn_suffix" {
  type = string
}

variable "distribution_ids" {
  description = "IDs de las distribuciones de CloudFront: root y app."
  type        = map(string)
}

variable "db_instance_id" {
  type = string
}

variable "db_allocated_storage_gb" {
  type = number
}

variable "db_connections_alarm_threshold" {
  type = number
}

variable "redis_cluster_ids" {
  description = "Nodos de Redis (CacheClusterId): una alarma de memoria por nodo."
  type        = list(string)
}

variable "ecs_cluster_name" {
  type = string
}

variable "worker_log_group_name" {
  type = string
}

variable "app_5xx_threshold" {
  description = "5xx de la app (targets) en 5 min, dos períodos seguidos."
  type        = number
  default     = 10
}

variable "alb_5xx_threshold" {
  description = "5xx generados por el propio ALB en 5 min."
  type        = number
  default     = 10
}

variable "latency_p95_seconds" {
  description = "p95 de TargetResponseTime, tres períodos de 5 min."
  type        = number
  default     = 2
}

variable "cloudfront_5xx_rate_percent" {
  type    = number
  default = 5
}

variable "db_cpu_percent" {
  type    = number
  default = 80
}

variable "db_free_storage_fraction" {
  description = "Fracción del disco asignado por debajo de la cual avisa."
  type        = number
  default     = 0.2
}

variable "redis_memory_percent" {
  type    = number
  default = 80
}

variable "queue_waiting_threshold" {
  type    = number
  default = 100
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

locals {
  namespace = "Nutreitor/${var.name}"
  alb       = { LoadBalancer = var.alb_arn_suffix }
  alb_tg    = { LoadBalancer = var.alb_arn_suffix, TargetGroup = var.target_group_arn_suffix }

  # Una fila por alarma. statistic o extended_statistic, nunca los dos.
  base_alarms = {
    "app-5xx" = {
      description = "La app devuelve 5xx."
      namespace   = "AWS/ApplicationELB", metric = "HTTPCode_Target_5XX_Count", dimensions = local.alb_tg
      statistic   = "Sum", extended = null, period = 300, periods = 2
      comparison  = "GreaterThanThreshold", threshold = var.app_5xx_threshold
    }
    "alb-5xx" = {
      description = "El ALB devuelve 5xx (sin destinos, timeouts)."
      namespace   = "AWS/ApplicationELB", metric = "HTTPCode_ELB_5XX_Count", dimensions = local.alb
      statistic   = "Sum", extended = null, period = 300, periods = 1
      comparison  = "GreaterThanThreshold", threshold = var.alb_5xx_threshold
    }
    "latency" = {
      description = "La app responde lento (p95)."
      namespace   = "AWS/ApplicationELB", metric = "TargetResponseTime", dimensions = local.alb_tg
      statistic   = null, extended = "p95", period = 300, periods = 3
      comparison  = "GreaterThanThreshold", threshold = var.latency_p95_seconds
    }
    "unhealthy-hosts" = {
      description = "Hay tareas de la web que no pasan el health check."
      namespace   = "AWS/ApplicationELB", metric = "UnHealthyHostCount", dimensions = local.alb_tg
      statistic   = "Maximum", extended = null, period = 300, periods = 1
      comparison  = "GreaterThanThreshold", threshold = 0
    }
    "db-cpu" = {
      description = "CPU de RDS alta."
      namespace   = "AWS/RDS", metric = "CPUUtilization", dimensions = { DBInstanceIdentifier = var.db_instance_id }
      statistic   = "Average", extended = null, period = 300, periods = 3
      comparison  = "GreaterThanThreshold", threshold = var.db_cpu_percent
    }
    "db-connections" = {
      description = "Demasiadas conexiones a RDS."
      namespace   = "AWS/RDS", metric = "DatabaseConnections", dimensions = { DBInstanceIdentifier = var.db_instance_id }
      statistic   = "Maximum", extended = null, period = 300, periods = 1
      comparison  = "GreaterThanThreshold", threshold = var.db_connections_alarm_threshold
    }
    "db-storage" = {
      description = "Queda poco disco en RDS."
      namespace   = "AWS/RDS", metric = "FreeStorageSpace", dimensions = { DBInstanceIdentifier = var.db_instance_id }
      statistic   = "Minimum", extended = null, period = 300, periods = 1
      comparison  = "LessThanThreshold", threshold = var.db_free_storage_fraction * var.db_allocated_storage_gb * 1073741824
    }
    "queue-waiting" = {
      description = "La cola del worker se acumula."
      namespace   = local.namespace, metric = "QueueWaiting", dimensions = {}
      statistic   = "Maximum", extended = null, period = 300, periods = 3
      comparison  = "GreaterThanThreshold", threshold = var.queue_waiting_threshold
    }
    "jobs-failed" = {
      description = "Jobs del worker que fallaron sin más reintentos."
      namespace   = local.namespace, metric = "JobsFailedFinal", dimensions = {}
      statistic   = "Sum", extended = null, period = 3600, periods = 1
      comparison  = "GreaterThanThreshold", threshold = 0
    }
  }

  cloudfront_alarms = {
    for k, id in var.distribution_ids : "cloudfront-5xx-${k}" => {
      description = "CloudFront (${k}) devuelve 5xx."
      namespace   = "AWS/CloudFront", metric = "5xxErrorRate", dimensions = { DistributionId = id, Region = "Global" }
      statistic   = "Average", extended = null, period = 300, periods = 2
      comparison  = "GreaterThanThreshold", threshold = var.cloudfront_5xx_rate_percent
    }
  }

  redis_alarms = {
    for id in var.redis_cluster_ids : "redis-memory-${id}" => {
      description = "Memoria de Redis (${id}) alta."
      namespace   = "AWS/ElastiCache", metric = "DatabaseMemoryUsagePercentage", dimensions = { CacheClusterId = id }
      statistic   = "Average", extended = null, period = 300, periods = 2
      comparison  = "GreaterThanThreshold", threshold = var.redis_memory_percent
    }
  }

  alarms = merge(local.base_alarms, local.cloudfront_alarms, local.redis_alarms)
}

# ── Topic y suscripción ───────────────────────────────────────────────────────

resource "aws_sns_topic" "alarms" {
  name              = "${var.name}-alarms"
  kms_master_key_id = var.kms_key_arn
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

resource "aws_sns_topic_policy" "alarms" {
  arn = aws_sns_topic.alarms.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudWatchAlarms"
        Effect    = "Allow"
        Principal = { Service = "cloudwatch.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.alarms.arn
        Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id } }
      },
      {
        Sid       = "EcsEvents"
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.alarms.arn
        Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.ecs.arn } }
      },
    ]
  })
}

# ── Métricas del worker (línea JSON en su log, ver apps/worker/src/metrics.ts) ─

locals {
  worker_metrics = {
    QueueWaiting    = "$.waiting"
    JobsFailedFinal = "$.failed_final"
  }
}

resource "aws_cloudwatch_log_metric_filter" "worker" {
  for_each       = local.worker_metrics
  name           = "${var.name}-${each.key}"
  log_group_name = var.worker_log_group_name
  pattern        = "{ $.metric = \"worker_queue\" }"

  metric_transformation {
    name      = each.key
    namespace = local.namespace
    value     = each.value
  }
}

# ── Alarmas ───────────────────────────────────────────────────────────────────

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each = local.alarms

  alarm_name          = "${var.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = length(each.value.dimensions) > 0 ? each.value.dimensions : null
  statistic           = each.value.statistic
  extended_statistic  = each.value.extended
  period              = each.value.period
  evaluation_periods  = each.value.periods
  comparison_operator = each.value.comparison
  threshold           = each.value.threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]

  depends_on = [aws_cloudwatch_log_metric_filter.worker]
}

# ── Servicio que no levanta (EventBridge) ─────────────────────────────────────

resource "aws_cloudwatch_event_rule" "ecs" {
  name        = "${var.name}-ecs-deploy-failed"
  description = "Un deploy de ECS falló o las tareas no logran arrancar."
  event_pattern = jsonencode({
    source        = ["aws.ecs"]
    "detail-type" = ["ECS Deployment State Change", "ECS Service Action"]
    resources = [{
      prefix = "arn:aws:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:service/${var.ecs_cluster_name}/"
    }]
    detail = {
      eventName = ["SERVICE_DEPLOYMENT_FAILED", "SERVICE_TASK_START_IMPAIRED"]
    }
  })
}

resource "aws_cloudwatch_event_target" "ecs" {
  rule      = aws_cloudwatch_event_rule.ecs.name
  target_id = "sns"
  arn       = aws_sns_topic.alarms.arn
}

output "topic_arn" {
  value = aws_sns_topic.alarms.arn
}
