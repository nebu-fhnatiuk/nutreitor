# terraform test con un provider simulado: no toca AWS.
mock_provider "aws" {
  mock_data "aws_elb_service_account" {
    defaults = { arn = "arn:aws:iam::127311923021:root" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::nutreitor-test-logs" }
  }
}

variables {
  name                = "nutreitor-test"
  retention_days      = 30
  deletion_protection = false
}

run "bucket_de_logs" {
  assert {
    condition     = aws_s3_bucket.this.bucket == "nutreitor-test-logs"
    error_message = "El bucket se llama <name>-logs."
  }
  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.this.block_public_acls,
      aws_s3_bucket_public_access_block.this.block_public_policy,
      aws_s3_bucket_public_access_block.this.ignore_public_acls,
      aws_s3_bucket_public_access_block.this.restrict_public_buckets,
    ])
    error_message = "El acceso público tiene que estar bloqueado."
  }
  assert {
    condition     = one(one(aws_s3_bucket_lifecycle_configuration.this.rule).expiration).days == 30
    error_message = "Los logs se borran a los retention_days."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.this.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "Cifrado SSE-S3 (los logs del ALB no admiten KMS)."
  }
  assert {
    condition     = output.bucket == "nutreitor-test-logs"
    error_message = "El output bucket es el nombre del bucket."
  }
}
