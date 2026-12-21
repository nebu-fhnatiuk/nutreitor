# terraform test con provider simulado: no toca AWS.
mock_provider "aws" {}

variables {
  name                        = "nutreitor-test"
  subnet_ids                  = ["subnet-a", "subnet-b"]
  db_security_group_id        = "sg-db"
  redis_security_group_id     = "sg-redis"
  kms_key_arn                 = "arn:aws:kms:us-east-1:000000000000:key/x"
  db_instance_class           = "db.t4g.micro"
  db_allocated_storage_gb     = 20
  db_max_allocated_storage_gb = 50
  db_multi_az                 = false
  db_backup_retention_days    = 3
  deletion_protection         = false
  owner_password              = "x"
  credentials_version         = 1
  redis_node_type             = "cache.t4g.micro"
  redis_replicas              = 1
}

# Las alarmas de memoria de Redis usan estos ids como claves de for_each: tienen que
# conocerse en el plan, también en el primer apply de un entorno nuevo.
run "redis_cluster_ids_conocidos_en_el_plan" {
  command = plan

  assert {
    condition     = output.redis_cluster_ids == ["nutreitor-test-001", "nutreitor-test-002"]
    error_message = "Un id por nodo (<name>-001, -002…), conocido antes del apply."
  }
}
