# terraform test con provider simulado: no toca AWS.
mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "us-east-1" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:000000000000:nutreitor-test-alarms" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:us-east-1:000000000000:rule/x" }
  }
}

variables {
  name                           = "nutreitor-test"
  kms_key_arn                    = "arn:aws:kms:us-east-1:000000000000:key/x"
  alarm_email                    = "alarmas@example.com"
  alb_arn_suffix                 = "app/nutreitor-test/1"
  target_group_arn_suffix        = "targetgroup/nutreitor-test-web/1"
  distribution_ids               = { root = "EROOT", app = "EAPP" }
  db_instance_id                 = "nutreitor-test"
  db_allocated_storage_gb        = 20
  db_connections_alarm_threshold = 60
  redis_cluster_ids              = ["a", "b"]
  ecs_cluster_name               = "nutreitor-test"
  worker_log_group_name          = "/ecs/nutreitor-test/worker"
}

run "alarmas" {
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.this) == 13
    error_message = "13 alarmas: 4 del ALB, 2 de CloudFront, 3 de RDS, 2 de la cola y 2 de Redis."
  }
  assert {
    condition = alltrue([
      for a in aws_cloudwatch_metric_alarm.this :
      a.alarm_actions == toset([aws_sns_topic.alarms.arn]) && a.ok_actions == toset([aws_sns_topic.alarms.arn])
    ])
    error_message = "Todas las alarmas avisan al topic al dispararse y al volver a OK."
  }
  assert {
    condition     = alltrue([for a in aws_cloudwatch_metric_alarm.this : a.treat_missing_data == "notBreaching"])
    error_message = "Sin datos (staging de noche, worker callado) no es una alarma."
  }
  assert {
    condition     = alltrue([for a in aws_cloudwatch_metric_alarm.this : startswith(a.alarm_name, "nutreitor-test-")])
    error_message = "Los nombres empiezan con el nombre del entorno."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.this["db-storage"].threshold == 0.2 * 20 * 1073741824
    error_message = "El espacio libre de RDS alarma por debajo del 20 %."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.this["cloudfront-5xx-app"].dimensions == tomap({ DistributionId = "EAPP", Region = "Global" })
    error_message = "Las métricas de CloudFront van con Region = Global."
  }
  assert {
    condition     = aws_sns_topic.alarms.name == "nutreitor-test-alarms" && aws_sns_topic.alarms.kms_master_key_id == var.kms_key_arn
    error_message = "Topic <name>-alarms cifrado con la llave del entorno."
  }
  assert {
    condition     = aws_sns_topic_subscription.email.protocol == "email" && aws_sns_topic_subscription.email.endpoint == "alarmas@example.com"
    error_message = "La suscripción es por mail a alarm_email."
  }
  assert {
    condition = alltrue([
      for f in aws_cloudwatch_log_metric_filter.worker :
      f.pattern == "{ $.metric = \"worker_queue\" }" && f.log_group_name == "/ecs/nutreitor-test/worker" && one(f.metric_transformation).namespace == "Nutreitor/nutreitor-test"
    ])
    error_message = "Los metric filters leen la línea worker_queue del log del worker."
  }
  assert {
    condition     = toset([for f in aws_cloudwatch_log_metric_filter.worker : one(f.metric_transformation).name]) == toset(["QueueWaiting", "JobsFailedFinal"])
    error_message = "Una métrica para la cola y otra para los jobs fallidos."
  }
  assert {
    condition     = strcontains(aws_cloudwatch_event_rule.ecs.event_pattern, "arn:aws:ecs:us-east-1:000000000000:service/nutreitor-test/")
    error_message = "La regla de EventBridge mira sólo los servicios del cluster del entorno."
  }
}
