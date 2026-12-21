# terraform test con providers simulados: no toca AWS.
mock_provider "aws" {
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/x" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/x/1" }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = { arn = "arn:aws:cloudfront::000000000000:function/x" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:000000000000:certificate/x"
      domain_validation_options = [{
        domain_name           = "test.nutreitor.com"
        resource_record_name  = "_x.test.nutreitor.com."
        resource_record_type  = "CNAME"
        resource_record_value = "_y.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { arn = "arn:aws:cloudfront::000000000000:distribution/EXAMPLE" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/x/1" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/x" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/x/1" }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = { arn = "arn:aws:cloudfront::000000000000:function/x" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:000000000000:certificate/x"
      domain_validation_options = [{
        domain_name           = "test.nutreitor.com"
        resource_record_name  = "_x.test.nutreitor.com."
        resource_record_type  = "CNAME"
        resource_record_value = "_y.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { arn = "arn:aws:cloudfront::000000000000:distribution/EXAMPLE" }
  }
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:000000000000:global/webacl/x/1" }
  }
  mock_resource "aws_cloudwatch_log_delivery_destination" {
    defaults = { arn = "arn:aws:logs:us-east-1:000000000000:delivery-destination:x" }
  }
}

variables {
  name                  = "nutreitor-test"
  root_domain           = "test.nutreitor.com"
  zone_id               = "Z0000000000000000000"
  vpc_id                = "vpc-0000"
  public_subnet_ids     = ["subnet-a", "subnet-b"]
  alb_security_group_id = "sg-0000"
  deletion_protection   = false
  logs_bucket           = "nutreitor-test-logs"
  logs_bucket_arn       = "arn:aws:s3:::nutreitor-test-logs"
}

run "waf_en_las_dos_distribuciones_contando" {
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  assert {
    condition     = aws_wafv2_web_acl.this.scope == "CLOUDFRONT"
    error_message = "La ACL de CloudFront tiene scope CLOUDFRONT."
  }
  assert {
    condition = alltrue([
      aws_cloudfront_distribution.root.web_acl_id == aws_wafv2_web_acl.this.arn,
      aws_cloudfront_distribution.app.web_acl_id == aws_wafv2_web_acl.this.arn,
    ])
    error_message = "Las dos distribuciones usan la misma ACL."
  }
  assert {
    condition     = length(aws_wafv2_web_acl.this.rule) == 5
    error_message = "Cuatro grupos administrados más el límite por IP."
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule :
      length(r.override_action) == 0 ? length(one(r.action).count) == 1 : length(one(r.override_action).count) == 1
    ])
    error_message = "En modo count, todas las reglas cuentan."
  }
  assert {
    condition     = one(aws_lb.this.access_logs).bucket == "nutreitor-test-logs" && one(aws_lb.this.access_logs).enabled
    error_message = "El ALB escribe sus logs de acceso en el bucket de logs."
  }
  assert {
    condition = alltrue([
      for d in aws_cloudwatch_log_delivery.cloudfront : !contains(d.record_fields, "cs-uri-query") && !contains(d.record_fields, "cs(Cookie)")
    ])
    error_message = "Los logs de CloudFront no guardan query string ni cookies."
  }
  assert {
    condition     = length(aws_cloudwatch_log_delivery.cloudfront) == 2
    error_message = "Una entrega de logs por distribución."
  }
}

run "waf_bloqueando_no_corta_la_foto" {
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  variables {
    waf_mode = "block"
  }

  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule :
      length(r.override_action) == 0 ? length(one(r.action).block) == 1 : length(one(r.override_action).none) == 1
    ])
    error_message = "En modo block, los grupos no se pisan y el límite por IP bloquea."
  }
  assert {
    condition = anytrue([
      for r in aws_wafv2_web_acl.this.rule : r.name == "common" && anytrue([
        for o in one(one(r.statement).managed_rule_group_statement).rule_action_override :
        o.name == "SizeRestrictions_BODY" && length(one(o.action_to_use).count) == 1
      ])
    ])
    error_message = "SizeRestrictions_BODY queda contando: si no, bloquea la subida de la foto."
  }
}

run "waf_mode_invalido" {
  command = plan
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  variables {
    waf_mode = "otro"
  }
  expect_failures = [var.waf_mode]
}
