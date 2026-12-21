mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "us-east-1" }
  }
}

variables {
  name            = "nutreitor-test"
  cidr            = "10.20.0.0/16"
  azs             = ["us-east-1a", "us-east-1b"]
  nat_per_az      = false
  logs_bucket_arn = "arn:aws:s3:::nutreitor-test-logs"
}

run "flow_logs_de_la_vpc" {
  assert {
    condition     = aws_flow_log.vpc.traffic_type == "ALL"
    error_message = "Por defecto se registra todo el tráfico."
  }
  assert {
    condition     = aws_flow_log.vpc.log_destination_type == "s3"
    error_message = "Los flow logs van a S3."
  }
  assert {
    condition     = aws_flow_log.vpc.log_destination == "arn:aws:s3:::nutreitor-test-logs/vpc/"
    error_message = "Los flow logs van al prefijo vpc/ del bucket de logs."
  }
  assert {
    condition     = aws_flow_log.vpc.max_aggregation_interval == 600
    error_message = "Agregación de 10 minutos."
  }
}
