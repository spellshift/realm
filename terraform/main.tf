# 1. Configure OAuth Consent Flow
# 2. Add CNAME Record for OAUTH Domain
# 3. Run Terraform :)

terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "5.15.0"
    }
    random = {
      source = "hashicorp/random"
    }
  }
}

resource "random_password" "defaultmysql" {
  length           = 16
  special          = true
  override_special = "!#$%&*()-_=+[]{}<>:?"
}

variable "resource_prefix" {
  type        = string
  description = "Six-character prefix for GCP resource names to support multiple Tavern instances in the same project. Defaults to tavern."
  default     = "tavern"

  validation {
    condition     = can(regex("^[a-zA-Z0-9]{6}$", var.resource_prefix))
    error_message = "resource_prefix must be 6 alphanumeric characters."
  }
}

locals {
  resource_prefix      = var.resource_prefix
  default_oauth_domain = "${local.resource_prefix}-tavern-${data.google_project.project.number}.${var.gcp_region}.run.app"
  oauth_domain         = var.oauth_domain != "" ? var.oauth_domain : local.default_oauth_domain
}

output "resource_prefix" {
  description = "Prefix used for GCP resource names in this deployment."
  value       = local.resource_prefix
}

resource "random_password" "builder_enrollment" {
  length  = 43
  special = false
}

output "builder_enrollment_token" {
  description = "One-time builder enrollment token to hand to a builder. Rotate explicitly after use."
  value       = local.builder_enrollment_token
  sensitive   = true
}

variable "redirector_enrollment_tokens" {
  type        = list(string)
  description = "One one-time token per logical redirector deployment, in HTTP, DNS, ICMP, QUIC order. Empty generates one per deployment."
  default     = []
  sensitive   = true

  validation {
    condition = alltrue([
      for t in var.redirector_enrollment_tokens :
      try(length(t) >= 32 && length(t) <= 4096 && !can(regex("[,\\s]", t)), false)
    ])
    error_message = "Each token in redirector_enrollment_tokens must be 32 to 4096 characters long and must not be empty or contain whitespace or commas."
  }
}

resource "random_password" "redirector_enrollment" {
  for_each = nonsensitive(length(var.redirector_enrollment_tokens)) == 0 ? toset(local.redirector_deployment_keys) : toset([])
  length   = 43
  special  = false
}

locals {
  redirector_http_keys        = [for redir in local.http_redirectors : "${redir.transport}:${redir.domain}"]
  redirector_dns_key          = "dns:${join(",", sort([for redir in local.dns_redirectors : redir.domain]))}"
  redirector_icmp_keys        = [for redir in local.icmp_redirectors : "icmp:${redir.domain}"]
  redirector_quic_keys        = [for redir in local.quic_redirectors : "quic:${redir.domain}"]
  redirector_deployment_keys  = concat(local.redirector_http_keys, length(local.dns_redirectors) > 0 ? [local.redirector_dns_key] : [], local.redirector_icmp_keys, local.redirector_quic_keys)
  redirector_deployment_count = length(local.redirector_deployment_keys)
  redirector_tokens           = length(var.redirector_enrollment_tokens) > 0 ? var.redirector_enrollment_tokens : [for key in local.redirector_deployment_keys : random_password.redirector_enrollment[key].result]
  redirector_token_by_key     = { for index, key in local.redirector_deployment_keys : key => try(local.redirector_tokens[index], "") }
  redirector_management_url   = var.oauth_domain != "" ? "https://${var.oauth_domain}" : google_cloud_run_service.tavern.status[0].url
}

resource "terraform_data" "redirector_token_count" {
  input = local.redirector_deployment_count
  lifecycle {
    precondition {
      condition     = length(distinct(local.redirector_deployment_keys)) == local.redirector_deployment_count && length(local.redirector_tokens) == local.redirector_deployment_count && length(distinct(local.redirector_tokens)) == length(local.redirector_tokens)
      error_message = "redirector_enrollment_tokens must contain one unique token per logical redirector deployment"
    }
  }
}

variable "redirector_upstream" {
  type        = string
  description = "Upstream that redirectors should point to. Defaults to oauth_domain when unset."
  default     = ""
}

locals {
  # Fall back to the oauth_domain (or its deterministic Cloud Run default) when no explicit redirector_upstream is given.
  redirector_upstream = var.redirector_upstream != "" ? var.redirector_upstream : local.oauth_domain
}

variable "redirector_dns_ns_prefix" {
  type        = string
  description = "DNS NS record prefix for DNS redirectors."
  default     = "ns1"
}

variable "redirectors" {
  type = list(object({
    domain    = string
    transport = string
  }))
  description = "List of redirector domains and transports to configure."
  default     = []
}
# redirectors = [{
#   transport = "grpc",
#   domain = "grpc.example.com"
# },{
#   transport = "http1",
#   domain = "http1.example.com"
# },{
#   transport = "dns",
#   domain = "dns.example.com"
# },{
#   transport = "icmp",
#   domain = "icmp.example.com"
# },{
#   transport = "quic",
#   domain = "quic.example.com"
# }]
# Note: For DNS an A record for example.com and dns.example.com will be created in addition to the NS record for dns.example.com
# Note: For ICMP, each redirector gets its own VM with a unique IP. An A record is created per redirector enabling FQDN-based agent configuration (e.g. icmp://icmp.example.com).


variable "tavern_container_image" {
  type        = string
  description = "Docker container to deploy"
  default     = "ghcr.io/spellshift/realm/tavern:latest"
}

variable "redirector_boot_disk_image" {
  type        = string
  description = "Boot disk image for redirector compute instances"
  default     = "projects/cos-cloud/global/images/cos-stable-121-18867-294-134"
}

variable "redirector_boot_disk_size" {
  type        = number
  description = "Boot disk size in GB for redirector compute instances"
  default     = 10
}

variable "redirector_machine_type" {
  type        = string
  description = "Machine type for redirector compute instances"
  default     = "e2-small"
}

variable "builder_enabled" {
  type        = bool
  description = "Deploy the Tavern builder VM. Set to false to skip builder deployment entirely."
  default     = true
}

variable "builder_machine_type" {
  type        = string
  description = "Machine type for the builder compute instance (defaults to f1-micro per deployment guidance)."
  default     = "e2-medium"
}

variable "builder_boot_disk_image" {
  type        = string
  description = "Boot disk image for the builder compute instance (Container-Optimized OS)."
  default     = "projects/cos-cloud/global/images/cos-stable-121-18867-294-134"
}

variable "builder_boot_disk_size" {
  type        = number
  description = "Boot disk size in GB for the builder compute instance. Only needs room for the COS OS and pulled Docker build images now that the Cargo build cache lives on builder_cache_disk_size's separate disk."
  default     = 16
}

variable "builder_cache_disk_size" {
  type        = number
  description = "Size in GB of the separate persistent disk backing the builder's Docker build cache. Kept off the COS boot disk because COS mounts the boot disk's writable paths (/home, /var, /mnt/stateful_partition) noexec, which breaks running build scripts (e.g. cargo) directly out of a cache dir there."
  default     = 50
}

variable "builder_upstream" {
  type        = string
  description = "Upstream Tavern URL the builder enrolls against and connects to over gRPC. Defaults to the Tavern Cloud Run URL (or the OAuth domain when configured)."
  default     = ""
}

variable "builder_supported_targets" {
  type        = list(string)
  description = "Platforms the builder will compile agents for."
  default     = ["linux", "windows"]
  validation {
    condition     = length(var.builder_supported_targets) > 0
    error_message = "builder_supported_targets must list at least one platform (linux, windows, or macos)."
  }
}

variable "builder_enrollment_token" {
  type        = string
  description = "Preset one-time builder enrollment token. If empty, the generated random token (output as builder_enrollment_token) is used."
  default     = ""
  sensitive   = true
}

variable "tavern_request_timeout_seconds" {
  type        = number
  description = "How many seconds before a request is dropped, defaults to 3600 (the maximum) to accommodate reverse shells (which are killed when this timeout is reached)"
  default     = 3600

  validation {
    condition     = var.tavern_request_timeout_seconds >= 1 && var.tavern_request_timeout_seconds <= 3600
    error_message = "tavern_request_timeout_seconds must be a value between 1 and 3600 seconds"
  }
}

variable "gcp_project" {
  type        = string
  description = "GCP Project ID for deployment"
  validation {
    condition     = length(var.gcp_project) > 0
    error_message = "Must provide a valid gcp_project"
  }
}

data "google_project" "project" {
  project_id = var.gcp_project
}

data "google_dns_managed_zones" "zones" {
  project = var.gcp_project
}

# Lookup the oauth_domain_zone if able
locals {
  domain_zone_map = {
    for zone in data.google_dns_managed_zones.zones.managed_zones :
    zone.dns_name => zone.name
  }
  oauth_top_domain_arr = split(".", var.oauth_domain)
  # Skip when oauth_domain is unset: split("", ".") yields a single-element list, which slice() below can't handle.
  oauth_top_domain = var.oauth_domain == "" ? "" : format("%s.", join(".", slice(local.oauth_top_domain_arr, length(local.oauth_top_domain_arr)-2, length(local.oauth_top_domain_arr))))
  oauth_domain_zone = local.oauth_top_domain == "" ? "" : (contains(keys(local.domain_zone_map), local.oauth_top_domain) ? local.domain_zone_map[local.oauth_top_domain] : "")
}

output "oauth_domain_configuration" {
  value = local.oauth_domain_zone == "" ? format("Unable to find a managed DNS zone for the domain: %s. Skipping auotamatic DNS record configuration consult the documentation for manual setup https://docs.realm.pub/admin-guide/tavern", var.oauth_domain) : "DNS Zone found automatic configuration will be attempted"
}

data "google_dns_managed_zone" "oauth_dns_zone" {
  count = local.oauth_domain_zone == "" ? 0 : 1
  name  = local.oauth_domain_zone
}

resource "google_dns_record_set" "oauth_dns_record" {
  count = local.oauth_domain_zone == "" ? 0 : 1
  name  = format("%s.", var.oauth_domain)
  type  = "CNAME"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.oauth_dns_zone[count.index].name

  rrdatas = ["ghs.googlehosted.com."]
}


variable "gcp_region" {
  type        = string
  description = "GCP Region for deployment"
  default     = "us-east4"
}

variable "disable_gcp_pubsub" {
  type        = bool
  description = "Disables GCP pubsub setup and instead defaults to inmem pubsub, suitable for use-cases where only one tavern instance will exist and distributed orchestration is unnecessary"
  default     = false
}

variable "gcp_pubsub_topic_shell_input" {
  type        = string
  description = "Name of the GCP pubsub topic to create for shell input"
  default     = "shell_input"
}

variable "gcp_pubsub_topic_shell_output" {
  type        = string
  description = "Name of the GCP pubsub topic to create for shell output"
  default     = "shell_output"
}

variable "mysql_user" {
  type        = string
  description = "Username to set for the configured MySQL instance"
  default     = "tavern"
}
variable "mysql_passwd" {
  type        = string
  description = "Password to set for the configured MySQL instance"
  sensitive   = true
  default     = ""
}
variable "mysql_dbname" {
  type        = string
  description = "Name of the DB to create for the configured MySQL instance"
  default     = "tavern"
}
variable "mysql_tier" {
  type        = string
  description = "Instance tier to run the SQL database on, see `gcloud sql tiers list` for options"
  default     = "db-custom-2-7680"
}
variable "oauth_client_id" {
  type        = string
  description = "OAUTH_CLIENT_ID used to configure Tavern OAuth"
  default     = ""
}
variable "oauth_client_secret" {
  type        = string
  description = "OAUTH_CLIENT_SECRET used to configure Tavern OAuth"
  default     = ""
  sensitive   = true
}
variable "oauth_domain" {
  type        = string
  description = "OAUTH_DOMAIN used to configure Tavern OAuth"
  default     = ""
}
variable "oauth_proxy_url" {
  type        = string
  description = "URL of a shared oauthproxy deployment (dev only). When set, Tavern authenticates through the proxy and oauth_client_id/oauth_client_secret are not required; oauth_domain is optional and defaults to the Cloud Run URL."
  default     = ""
}
variable "min_scale" {
  type        = string
  description = "Minimum number of CloudRun containers to keep running"
  default     = "0"
}
variable "max_scale" {
  type        = string
  description = "Maximum number of CloudRun containers to run"
  default     = "10"
}
variable "enable_metrics" {
  type        = bool
  description = "Enable prometheus sidecar and Tavern metrics collection"
  default     = false
}
variable "enable_mcp" {
  type        = bool
  description = "Enable the AI MCP (Model Context Protocol) server endpoint"
  default     = false
}

provider "google" {
  project = var.gcp_project
  region  = var.gcp_region
}

resource "google_project_service" "compute_api" {
  service            = "compute.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service" "cloud_run_api" {
  service            = "run.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service" "secret_manager" {
  service            = "secretmanager.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service" "cloud_sqladmin_api" {
  service            = "sqladmin.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service" "cloud_scheduler_api" {
  service            = "cloudscheduler.googleapis.com"
  disable_on_destroy = false
}

resource "google_sql_database_instance" "tavern-sql-instance" {
  name                = "${local.resource_prefix}-db"
  database_version    = "MYSQL_8_0"
  region              = var.gcp_region
  deletion_protection = false

  settings {
    tier = var.mysql_tier

    database_flags {
      name  = "max_allowed_packet"
      value = "1073741824"
    }
  }

  depends_on = [
    google_project_service.compute_api,
    google_project_service.cloud_sqladmin_api
  ]
}

resource "google_sql_user" "tavern-user" {
  instance = google_sql_database_instance.tavern-sql-instance.name
  name     = var.mysql_user
  password = var.mysql_passwd == "" ? random_password.defaultmysql.result : var.mysql_passwd
}

resource "google_sql_database" "tavern-db" {
  name     = var.mysql_dbname
  instance = google_sql_database_instance.tavern-sql-instance.name
}

locals {
  tavern_container_name     = "tavern"
  prometheus_container_name = "prometheus-sidecar"
}

resource "google_service_account" "svctavern" {
  account_id  = "${local.resource_prefix}-svctavern"
  description = "The service account Realm's Tavern uses to connect to GCP based services. Managed by Terraform."
}

resource "google_secret_manager_secret" "tavern-grpc-priv-key" {
  secret_id = "${local.resource_prefix}-REALM_tavern_ed25519_private_key"

  replication {
    auto {
    }
  }
}

resource "google_secret_manager_secret_iam_binding" "tavern-secrets-read-binding" {
  project   = var.gcp_project
  secret_id = google_secret_manager_secret.tavern-grpc-priv-key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  members = [
    "serviceAccount:${google_service_account.svctavern.email}",
  ]
}

resource "google_secret_manager_secret_iam_binding" "tavern-secrets-write-binding" {
  project   = var.gcp_project
  secret_id = google_secret_manager_secret.tavern-grpc-priv-key.secret_id
  role      = "roles/secretmanager.secretVersionAdder"
  members = [
    "serviceAccount:${google_service_account.svctavern.email}",
  ]
}

resource "google_project_iam_member" "tavern-sqlclient-binding" {
  project = var.gcp_project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.svctavern.email}"
}

resource "google_project_iam_member" "tavern-metricwriter-binding" {
  project = var.gcp_project
  role    = "roles/monitoring.metricWriter"
  member  = "serviceAccount:${google_service_account.svctavern.email}"
}

resource "google_project_iam_member" "tavern-logwriter-binding" {
  project = var.gcp_project
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.svctavern.email}"
}

resource "google_project_iam_member" "tavern-pubsub-binding" {
  project = var.gcp_project
  role    = "roles/pubsub.editor"
  member  = "serviceAccount:${google_service_account.svctavern.email}"
}

resource "google_project_iam_custom_role" "tavern-cloud-scheduler" {
  role_id     = "${local.resource_prefix}CloudScheduler"
  title       = "${local.resource_prefix} Cloud Scheduler"
  description = "Least-privilege role for Tavern to create and list Cloud Scheduler jobs."
  permissions = [
    "cloudscheduler.jobs.create",
    "cloudscheduler.jobs.list",
  ]
}

resource "google_project_iam_member" "tavern-cloud-scheduler-binding" {
  project = var.gcp_project
  role    = google_project_iam_custom_role.tavern-cloud-scheduler.id
  member  = "serviceAccount:${google_service_account.svctavern.email}"
}

resource "google_pubsub_topic" "shell_input" {
  count = var.disable_gcp_pubsub ? 0 : 1
  name  = format("%s-%s", local.resource_prefix, var.gcp_pubsub_topic_shell_input)
}
resource "google_pubsub_subscription" "shell_input-sub" {
  count = var.disable_gcp_pubsub ? 0 : 1
  name  = format("%s-%s-sub", local.resource_prefix, var.gcp_pubsub_topic_shell_input)
  topic = google_pubsub_topic.shell_input[0].id
}
resource "google_pubsub_topic" "shell_output" {
  count = var.disable_gcp_pubsub ? 0 : 1
  name  = format("%s-%s", local.resource_prefix, var.gcp_pubsub_topic_shell_output)
}
resource "google_pubsub_subscription" "shell_output-sub" {
  count = var.disable_gcp_pubsub ? 0 : 1
  name  = format("%s-%s-sub", local.resource_prefix, var.gcp_pubsub_topic_shell_output)
  topic = google_pubsub_topic.shell_output[0].id
}

resource "google_cloud_run_service" "tavern" {
  name     = "${local.resource_prefix}-tavern"
  location = var.gcp_region

  traffic {
    percent         = 100
    latest_revision = true
  }

  template {
    spec {
      service_account_name = google_service_account.svctavern.email
      // Controls request timeout, must be long-lived to enable reverse shell support
      timeout_seconds = var.tavern_request_timeout_seconds

      containers {
        name  = local.tavern_container_name
        image = var.tavern_container_image

        ports {
          container_port = 8000
        }
        env {
          name  = "TAVERN_RESOURCE_PREFIX"
          value = local.resource_prefix
        }
        env {
          name  = "MYSQL_NET"
          value = "unix"
        }
        env {
          name  = "MYSQL_USER"
          value = google_sql_user.tavern-user.name
        }
        env {
          name  = "MYSQL_PASSWD"
          value = google_sql_user.tavern-user.password
        }
        env {
          name  = "MYSQL_DB"
          value = google_sql_database.tavern-db.name
        }
        env {
          name  = "MYSQL_ADDR"
          value = format("/cloudsql/%s", google_sql_database_instance.tavern-sql-instance.connection_name)
        }
        env {
          name  = "OAUTH_CLIENT_ID"
          value = var.oauth_client_id
        }
        env {
          name  = "OAUTH_CLIENT_SECRET"
          value = var.oauth_client_secret
        }
        env {
          name = "OAUTH_DOMAIN"
          value = format("https://%s", local.oauth_domain)
        }
        // Only set OAUTH_PROXY_URL when an oauthproxy is in use.
        dynamic "env" {
          for_each = var.oauth_proxy_url == "" ? [] : [
            {
              name  = "OAUTH_PROXY_URL"
              value = var.oauth_proxy_url
            },
          ]
          content {
            name  = env.value.name
            value = env.value.value
          }
        }
        env {
          name  = "GCP_PROJECT_ID"
          value = var.gcp_project
        }
        env {
          name  = "REALM_BUILDER_ENROLLMENT_TOKENS"
          value = local.builder_enrollment_token
        }

        // Only configure GCP pubsub if it is not disabled
        dynamic "env" {
          for_each = var.disable_gcp_pubsub ? [] : [
            {
              name  = "PUBSUB_TOPIC_SHELL_INPUT"
              value = format("gcppubsub://%s", google_pubsub_topic.shell_input[0].id)
            },
            {
              name  = "PUBSUB_SUBSCRIPTION_SHELL_INPUT"
              value = format("gcppubsub://%s", google_pubsub_subscription.shell_input-sub[0].id)
            },
            {
              name  = "PUBSUB_TOPIC_SHELL_OUTPUT"
              value = format("gcppubsub://%s", google_pubsub_topic.shell_output[0].id)
            },
            {
              name  = "PUBSUB_SUBSCRIPTION_SHELL_OUTPUT"
              value = format("gcppubsub://%s", google_pubsub_subscription.shell_output-sub[0].id)
            }
          ]
          content {
            name  = env.value.name
            value = env.value.value
          }
        }

        env {
          name  = "DISABLE_DEFAULT_TOMES"
          value = ""
        }
        env {
          name  = "TAVERN_LOG"
          value = "prod"
        }

        env {
          name  = "ENABLE_METRICS"
          value = var.enable_metrics ? "1" : ""
        }
        env {
          name  = "ENABLE_AI_MCP"
          value = var.enable_mcp ? "1" : ""
        }
      }

      // Only create prometheus sidecar if metrics enabled
      dynamic "containers" {
        for_each = var.enable_metrics ? [{
          image = "us-docker.pkg.dev/cloud-ops-agents-artifacts/cloud-run-gmp-sidecar/cloud-run-gmp-sidecar:1.0.0"
          name  = local.prometheus_container_name
        }] : []
        content {
          name  = containers.value.name
          image = containers.value.image
        }
      }
    }

    metadata {
      annotations = {
        for k, v in {
          "autoscaling.knative.dev/minScale"          = var.min_scale
          "autoscaling.knative.dev/maxScale"          = var.max_scale
          "run.googleapis.com/cloudsql-instances"     = google_sql_database_instance.tavern-sql-instance.connection_name
          "run.googleapis.com/client-name"            = "terraform"
          "run.googleapis.com/sessionAffinity"        = true
          "run.googleapis.com/container-dependencies" = var.enable_metrics ? jsonencode({ "${local.prometheus_container_name}" = [local.tavern_container_name] }) : ""
        } : k => v if v != ""
      }
    }
  }
  autogenerate_revision_name = true

  depends_on = [
    google_project_iam_member.tavern-sqlclient-binding,
    google_secret_manager_secret_iam_binding.tavern-secrets-read-binding,
    google_secret_manager_secret_iam_binding.tavern-secrets-write-binding,
    google_project_iam_member.tavern-metricwriter-binding,
    google_project_iam_member.tavern-logwriter-binding,
    google_project_iam_member.tavern-pubsub-binding,
    google_project_iam_member.tavern-cloud-scheduler-binding,
    google_project_service.cloud_run_api,
    google_project_service.cloud_sqladmin_api,
    google_project_service.cloud_scheduler_api,
    google_sql_user.tavern-user,
    google_sql_database.tavern-db,
    terraform_data.redirector_token_count
  ]
}

resource "google_cloud_run_service_iam_binding" "no-auth-required" {
  location = google_cloud_run_service.tavern.location
  service  = google_cloud_run_service.tavern.name
  role     = "roles/run.invoker"
  members = [
    "allUsers"
  ]
}



# === Redirectors ===
# Setup redirectors svc accounts (one per logical deployment)
resource "google_service_account" "svctavern_redirector" {
  for_each    = toset(local.redirector_deployment_keys)
  account_id  = "r-${lower(local.resource_prefix)}-${substr(sha256(each.key), 0, 16)}"
  description = "The service account Realm's Tavern Redirector uses to connect to GCP based services. Managed by Terraform."
}

resource "google_secret_manager_secret" "redirector_identity" {
  for_each  = toset(local.redirector_deployment_keys)
  secret_id = "${local.resource_prefix}-redirector-identity-${substr(sha256(each.key), 0, 24)}"
  replication {
    auto {}
  }
  depends_on = [google_project_service.secret_manager]
}

resource "google_secret_manager_secret_iam_member" "redirector_identity_read" {
  for_each  = toset(local.redirector_deployment_keys)
  project   = var.gcp_project
  secret_id = google_secret_manager_secret.redirector_identity[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.svctavern_redirector[each.key].email}"
}

resource "google_secret_manager_secret_iam_member" "redirector_identity_write" {
  for_each  = toset(local.redirector_deployment_keys)
  project   = var.gcp_project
  secret_id = google_secret_manager_secret.redirector_identity[each.key].secret_id
  role      = "roles/secretmanager.secretVersionAdder"
  member    = "serviceAccount:${google_service_account.svctavern_redirector[each.key].email}"
}

resource "google_project_iam_member" "redirector-metricwriter-binding" {
  for_each = toset(local.redirector_deployment_keys)
  project  = var.gcp_project
  role     = "roles/monitoring.metricWriter"
  member   = "serviceAccount:${google_service_account.svctavern_redirector[each.key].email}"
}

resource "google_project_iam_member" "redirector-logwriter-binding" {
  for_each = toset(local.redirector_deployment_keys)
  project  = var.gcp_project
  role     = "roles/logging.logWriter"
  member   = "serviceAccount:${google_service_account.svctavern_redirector[each.key].email}"
}

# Setup builder svc account
resource "google_service_account" "svcbuiltavern_builder" {
  account_id  = "${local.resource_prefix}-svcbuiltavern-builder"
  description = "The service account Realm's Tavern Builder VM uses to connect to GCP based services. Managed by Terraform."
}

resource "google_project_iam_member" "builder-metricwriter-binding" {
  project = var.gcp_project
  role    = "roles/monitoring.metricWriter"
  member  = "serviceAccount:${google_service_account.svcbuiltavern_builder.email}"
}

resource "google_project_iam_member" "builder-logwriter-binding" {
  project = var.gcp_project
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.svcbuiltavern_builder.email}"
}

# Lookup the redirector domain if able
locals {
  domain_zone_map_of = {
    for zone in data.google_dns_managed_zones.zones.managed_zones :
    zone.dns_name => zone.name
  }
  redirectors_top_domains = {
    for redir in var.redirectors : redir.domain => format("%s.", join(".", slice(split(".", redir.domain), length(split(".", redir.domain)) - 2, length(split(".", redir.domain)))))
  }
  redirector_zones_http = [
    for redir in var.redirectors : {
      "domain" : redir.domain,
      "zone" : lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "")
    }
    if lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "") != "" && (redir.transport == "http1" || redir.transport == "grpc")
  ]
  redirector_zones_dns = [
    for redir in var.redirectors : {
      "domain" : redir.domain,
      "zone" : lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "")
    }
    if lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "") != "" && redir.transport == "dns"
  ]
  redirector_zones_missing = [
    for redir in var.redirectors : redir.domain
    if lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "") == ""
  ]
  http_redirectors = [
    for redir in var.redirectors : redir
    if redir.transport == "http1" || redir.transport == "grpc"
  ]
  dns_redirectors = [
    for redir in var.redirectors : redir
    if redir.transport == "dns"
  ]
  dns_domain_dsn = trimsuffix(join("", [for redir in local.dns_redirectors : "domain=${redir.domain}&"]), "&")
  icmp_redirectors = [
    for redir in var.redirectors : redir
    if redir.transport == "icmp"
  ]
  redirector_zones_icmp = [
    for idx, redir in local.icmp_redirectors : {
      "index" : idx,
      "domain" : redir.domain,
      "zone" : lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "")
    }
    if lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "") != ""
  ]

  quic_redirectors = [
    for redir in var.redirectors : redir
    if redir.transport == "quic"
  ]
  redirector_zones_quic = [
    for idx, redir in local.quic_redirectors : {
      "index" : idx,
      "domain" : redir.domain,
      "zone" : lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "")
    }
    if lookup(local.domain_zone_map, local.redirectors_top_domains[redir.domain], "") != ""
  ]
  quic_gce_defs = [for redir in local.quic_redirectors : yamlencode({
    spec = {
      containers = [{
        image   = var.tavern_container_image
        command = ["./tavern", "redirector", "--managed", "--transport", "quic", "--domain", redir.domain, "--identity-secret", google_secret_manager_secret.redirector_identity[local.redirector_quic_keys[idx]].id, "--management-url", local.redirector_management_url, "--listen", "0.0.0.0:443", local.redirector_upstream]
        env = [
          { name = "TAVERN_LOG", value = "prod" },
          { name = "TAVERN_RESOURCE_PREFIX", value = local.resource_prefix },
          { name = "REALM_REDIRECTOR_ENROLLMENT_TOKEN", value = local.redirector_token_by_key[local.redirector_quic_keys[idx]] },
        ]
        ports = [
          {
            containerPort = 443
            hostPort      = 443
            protocol      = "UDP"
          }
        ]
      }]
      restartPolicy = "Always"
    }
  })]
  quic_user_data_def = <<EOT
#cloud-config

write_files:
  - path: /etc/sysctl.d/99-quic-buffers.conf
    content: |
      net.core.rmem_max = 7500000
      net.core.wmem_max = 7500000
    permissions: '0644'
runcmd:
  - sysctl -p /etc/sysctl.d/99-quic-buffers.conf
EOT
}

output "redir_domain_configuration" {
  value = length(local.redirector_zones_missing) == 0 ? "All domains configured automatically" : format("Unable to configure DNS for the following: %s", join(",", local.redirector_zones_missing))
}

# Setup DNS for grpc / http transports
data "google_dns_managed_zone" "redir_dns_zone_http" {
  count = length(local.redirector_zones_http)
  name  = local.redirector_zones_http[count.index].zone
}

resource "google_dns_record_set" "redir_dns_record" {
  count = length(local.redirector_zones_http)
  name  = format("%s.", local.redirector_zones_http[count.index].domain)
  type  = "CNAME"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_http[count.index].name

  rrdatas = ["ghs.googlehosted.com."]
}

resource "google_cloud_run_service" "redirector" {
  count    = length(local.http_redirectors)
  name     = "${local.resource_prefix}-redirector-${local.http_redirectors[count.index].transport}${count.index}"
  location = var.gcp_region

  traffic {
    percent         = 100
    latest_revision = true
  }

  template {
    spec {
      service_account_name = google_service_account.svctavern_redirector[local.redirector_http_keys[count.index]].email
      // Controls request timeout, must be long-lived to enable reverse shell support
      timeout_seconds = var.tavern_request_timeout_seconds

      containers {
        name    = local.tavern_container_name
        image   = var.tavern_container_image
        command = ["/app/tavern", "redirector", "--managed", "--transport", local.http_redirectors[count.index].transport, "--domain", local.http_redirectors[count.index].domain, "--identity-secret", google_secret_manager_secret.redirector_identity[local.redirector_http_keys[count.index]].id, "--management-url", local.redirector_management_url, local.redirector_upstream]
        env {
          name  = "TAVERN_LOG"
          value = "prod"
        }
        env {
          name  = "REALM_REDIRECTOR_ENROLLMENT_TOKEN"
          value = local.redirector_token_by_key[local.redirector_http_keys[count.index]]
        }
        env {
          name  = "TAVERN_RESOURCE_PREFIX"
          value = local.resource_prefix
        }
        ports {
          container_port = 8080
        }
      }
    }

    metadata {
      annotations = {
        for k, v in {
          "autoscaling.knative.dev/minScale"   = var.min_scale
          "autoscaling.knative.dev/maxScale"   = var.max_scale
          "run.googleapis.com/client-name"     = "terraform"
          "run.googleapis.com/sessionAffinity" = true
          "run.googleapis.com/cpu-throttling"  = "false"
        } : k => v if v != ""
      }
    }
  }
  autogenerate_revision_name = true

  depends_on = [
    google_project_iam_member.redirector-metricwriter-binding,
    google_project_iam_member.redirector-logwriter-binding,
    google_secret_manager_secret_iam_member.redirector_identity_read,
    google_secret_manager_secret_iam_member.redirector_identity_write,
    terraform_data.redirector_token_count,
    google_cloud_run_service.tavern,
    google_project_service.cloud_run_api
  ]
}


resource "google_cloud_run_domain_mapping" "redirector-domain" {
  count    = length(local.http_redirectors)
  location = google_cloud_run_service.redirector[count.index].location
  name     = local.http_redirectors[count.index].domain

  metadata {
    namespace = google_cloud_run_service.redirector[count.index].project
  }

  spec {
    route_name = google_cloud_run_service.redirector[count.index].name
  }
}



# Setup DNS for DNS transports
data "google_dns_managed_zone" "redir_dns_zone_dns" {
  count = length(local.redirector_zones_dns)
  name  = local.redirector_zones_dns[count.index].zone
}
locals {
  dns_redirector_ip = length(local.redirector_zones_dns) > 0 ? google_compute_instance.dns_redirector[0].network_interface[0].access_config[0].nat_ip : "no dns redirectors set"
  dns_locals = [for index, value in local.redirector_zones_dns : {
    "dns_ns_domain" : format("%s.%s.", var.redirector_dns_ns_prefix, join(".", slice(split(".", local.redirector_zones_dns[index].domain), length(split(".", local.redirector_zones_dns[index].domain)) - 2, length(split(".", local.redirector_zones_dns[index].domain))))) # c2.example.com -> ns.example.com
    "dns_top_domain" : format("%s.", join(".", slice(split(".", local.redirector_zones_dns[index].domain), length(split(".", local.redirector_zones_dns[index].domain)) - 2, length(split(".", local.redirector_zones_dns[index].domain)))))                                 # c2.example.com -> example.com
  }]
}
resource "google_dns_record_set" "redir_dns_record_dns_a_subdomain" {
  count = length(local.dns_locals)
  name  = local.dns_locals[count.index].dns_ns_domain # A record ns1.example.com -> IP
  type  = "A"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_dns[count.index].name

  rrdatas = [local.dns_redirector_ip]
}

resource "google_dns_record_set" "redir_dns_record_dns_a_topdomain" {
  count = length(local.dns_locals)
  name  = local.dns_locals[count.index].dns_top_domain # A record example.com -> IP
  type  = "A"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_dns[count.index].name

  rrdatas = [local.dns_redirector_ip]
}

resource "google_dns_record_set" "redir_dns_record_dns_ns" {
  count = length(local.dns_locals)
  name  = format("%s.", local.redirector_zones_dns[count.index].domain) # NS record c2.example.com -> ns1.example.com
  type  = "NS"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_dns[count.index].name

  rrdatas = [local.dns_locals[count.index].dns_ns_domain]
}

locals {
  gce_def = length(local.dns_redirectors) > 0 ? yamlencode({
    spec = {
      containers = [{
        image   = var.tavern_container_image
        command = concat(["./tavern", "redirector", "--managed", "--transport", "dns", "--identity-secret", google_secret_manager_secret.redirector_identity[local.redirector_dns_key].id, "--management-url", local.redirector_management_url], flatten([for redir in local.dns_redirectors : ["--domain", redir.domain]]), ["--listen", "0.0.0.0:53?${local.dns_domain_dsn}", local.redirector_upstream])
        env = [
          {
            name  = "TAVERN_LOG"
            value = "prod"
          },
          {
            name  = "TAVERN_RESOURCE_PREFIX"
            value = local.resource_prefix
          },
          {
            name  = "REALM_REDIRECTOR_ENROLLMENT_TOKEN"
            value = local.redirector_token_by_key[local.redirector_dns_key]
          },
        ]
        ports = [
          {
            containerPort = 53
            hostPort      = 53
            protocol      = "UDP"
          },
          {
            containerPort = 53
            hostPort      = 53
            protocol      = "TCP"
          }
        ]
      }]
      restartPolicy = "Always"
    }
  }) : ""
  user_data_def = <<EOT
#cloud-config

write_files:
  - path: /etc/systemd/resolved.conf
    content: |
      [Resolve]
      # Set DNSStubListener to no to disable the local stub resolver
      DNSStubListener=no
    permissions: '0644'
runcmd:
  - systemctl stop systemd-resolved.service
  - systemctl disable systemd-resolved.service
  - rm /etc/resolv.conf
  - echo "nameserver 8.8.8.8" > /etc/resolv.conf
  - echo "nameserver 8.8.4.4" >> /etc/resolv.conf
EOT
}

resource "google_compute_firewall" "dns_redirector_allow_dns" {
  count   = length(local.dns_redirectors) > 0 ? 1 : 0
  name    = "${local.resource_prefix}-allow-dns-to-redirector"
  network = "default"

  allow {
    protocol = "udp"
    ports    = ["53"]
  }

  allow {
    protocol = "tcp"
    ports    = ["53"]
  }

  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.svctavern_redirector[local.redirector_dns_key].email]
}

# Hash the config content so we can force rebuilds on update
resource "terraform_data" "dns_redirector_metadata_hash" {
  count = length(local.dns_redirectors) > 0 ? 1 : 0
  input = sha256("${local.gce_def}-${local.user_data_def}")
}

resource "google_compute_instance" "dns_redirector" {
  count        = length(local.dns_redirectors) > 0 ? 1 : 0
  name         = "${local.resource_prefix}-redirector-dns${count.index}"
  machine_type = var.redirector_machine_type
  zone         = "${var.gcp_region}-b"

  boot_disk {
    initialize_params {
      image = var.redirector_boot_disk_image
      size  = var.redirector_boot_disk_size
    }
  }

  network_interface {
    network = "default"
    access_config {}
  }

  metadata = {
    gce-container-declaration = local.gce_def
    user-data                 = local.user_data_def
  }

  allow_stopping_for_update = true

  service_account {
    email  = google_service_account.svctavern_redirector[local.redirector_dns_key].email
    scopes = ["cloud-platform"]
  }

  lifecycle {
    replace_triggered_by = [
      terraform_data.dns_redirector_metadata_hash[count.index]
    ]
  }

  depends_on = [
    google_project_iam_member.redirector-metricwriter-binding,
    google_project_iam_member.redirector-logwriter-binding,
    google_secret_manager_secret_iam_member.redirector_identity_read,
    google_secret_manager_secret_iam_member.redirector_identity_write,
    terraform_data.redirector_token_count,
    google_cloud_run_service.tavern,
    google_project_service.compute_api
  ]
}

# Setup ICMP redirectors (one VM per redirector for unique IPs)
locals {
  icmp_gce_defs = [for redir in local.icmp_redirectors : yamlencode({
    spec = {
      containers = [{
        image   = var.tavern_container_image
        command = ["./tavern", "redirector", "--managed", "--transport", "icmp", "--domain", redir.domain, "--identity-secret", google_secret_manager_secret.redirector_identity[local.redirector_icmp_keys[idx]].id, "--management-url", local.redirector_management_url, "--listen", "0.0.0.0", local.redirector_upstream]
        env = [
          { name = "TAVERN_LOG", value = "prod" },
          { name = "TAVERN_RESOURCE_PREFIX", value = local.resource_prefix },
          { name = "REALM_REDIRECTOR_ENROLLMENT_TOKEN", value = local.redirector_token_by_key[local.redirector_icmp_keys[idx]] },
        ]
      }]
      restartPolicy = "Always"
    }
  })]
  icmp_user_data_def = <<EOT
#cloud-config

write_files:
  - path: /etc/sysctl.d/99-icmp-ignore.conf
    content: |
      net.ipv4.icmp_echo_ignore_all = 1
    permissions: '0644'
runcmd:
  - sysctl -p /etc/sysctl.d/99-icmp-ignore.conf
EOT
}

resource "google_compute_firewall" "icmp_redirector_allow_icmp" {
  count   = length(local.icmp_redirectors) > 0 ? 1 : 0
  name    = "${local.resource_prefix}-allow-icmp-to-redirector"
  network = "default"

  allow {
    protocol = "icmp"
  }

  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [for key in local.redirector_icmp_keys : google_service_account.svctavern_redirector[key].email]
}

resource "terraform_data" "icmp_redirector_metadata_hash" {
  count = length(local.icmp_redirectors)
  input = sha256("${local.icmp_gce_defs[count.index]}-${local.icmp_user_data_def}")
}

resource "google_compute_instance" "icmp_redirector" {
  count        = length(local.icmp_redirectors)
  name         = "${local.resource_prefix}-redirector-icmp${count.index}"
  machine_type = var.redirector_machine_type
  zone         = "${var.gcp_region}-b"

  boot_disk {
    initialize_params {
      image = var.redirector_boot_disk_image
      size  = var.redirector_boot_disk_size
    }
  }

  network_interface {
    network = "default"
    access_config {}
  }

  metadata = {
    gce-container-declaration = local.icmp_gce_defs[count.index]
    user-data                 = local.icmp_user_data_def
  }

  allow_stopping_for_update = true

  service_account {
    email  = google_service_account.svctavern_redirector[local.redirector_icmp_keys[count.index]].email
    scopes = ["cloud-platform"]
  }

  lifecycle {
    replace_triggered_by = [
      terraform_data.icmp_redirector_metadata_hash[count.index]
    ]
  }

  depends_on = [
    google_project_iam_member.redirector-metricwriter-binding,
    google_project_iam_member.redirector-logwriter-binding,
    google_secret_manager_secret_iam_member.redirector_identity_read,
    google_secret_manager_secret_iam_member.redirector_identity_write,
    terraform_data.redirector_token_count,
    google_cloud_run_service.tavern,
    google_project_service.compute_api
  ]
}

data "google_dns_managed_zone" "redir_dns_zone_icmp" {
  count = length(local.redirector_zones_icmp)
  name  = local.redirector_zones_icmp[count.index].zone
}

resource "google_dns_record_set" "redir_icmp_record_a" {
  count = length(local.redirector_zones_icmp)
  name  = format("%s.", local.redirector_zones_icmp[count.index].domain)
  type  = "A"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_icmp[count.index].name
  rrdatas      = [google_compute_instance.icmp_redirector[local.redirector_zones_icmp[count.index].index].network_interface[0].access_config[0].nat_ip]
}

# Setup QUIC redirectors (one VM per redirector for unique IPs)
resource "google_compute_firewall" "quic_redirector_allow_quic" {
  count   = length(local.quic_redirectors) > 0 ? 1 : 0
  name    = "${local.resource_prefix}-allow-quic-to-redirector"
  network = "default"

  allow {
    protocol = "udp"
    ports    = ["443"]
  }

  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [for key in local.redirector_quic_keys : google_service_account.svctavern_redirector[key].email]
}

resource "terraform_data" "quic_redirector_metadata_hash" {
  count = length(local.quic_redirectors)
  input = sha256("${local.quic_gce_defs[count.index]}-${local.quic_user_data_def}")
}

resource "google_compute_instance" "quic_redirector" {
  count        = length(local.quic_redirectors)
  name         = "${local.resource_prefix}-redirector-quic${count.index}"
  machine_type = var.redirector_machine_type
  zone         = "${var.gcp_region}-b"

  boot_disk {
    initialize_params {
      image = var.redirector_boot_disk_image
      size  = var.redirector_boot_disk_size
    }
  }

  network_interface {
    network = "default"
    access_config {}
  }

  metadata = {
    gce-container-declaration = local.quic_gce_defs[count.index]
    user-data                 = local.quic_user_data_def
  }

  allow_stopping_for_update = true

  service_account {
    email  = google_service_account.svctavern_redirector[local.redirector_quic_keys[count.index]].email
    scopes = ["cloud-platform"]
  }

  lifecycle {
    replace_triggered_by = [
      terraform_data.quic_redirector_metadata_hash[count.index]
    ]
  }

  depends_on = [
    google_project_iam_member.redirector-metricwriter-binding,
    google_project_iam_member.redirector-logwriter-binding,
    google_secret_manager_secret_iam_member.redirector_identity_read,
    google_secret_manager_secret_iam_member.redirector_identity_write,
    terraform_data.redirector_token_count,
    google_cloud_run_service.tavern,
    google_project_service.compute_api
  ]
}

data "google_dns_managed_zone" "redir_dns_zone_quic" {
  count = length(local.redirector_zones_quic)
  name  = local.redirector_zones_quic[count.index].zone
}

resource "google_dns_record_set" "redir_quic_record_a" {
  count = length(local.redirector_zones_quic)
  name  = format("%s.", local.redirector_zones_quic[count.index].domain)
  type  = "A"
  ttl   = 300

  managed_zone = data.google_dns_managed_zone.redir_dns_zone_quic[count.index].name
  rrdatas      = [google_compute_instance.quic_redirector[local.redirector_zones_quic[count.index].index].network_interface[0].access_config[0].nat_ip]
}

# Setup Tavern Builder VM
# Reuses the Container-Optimized OS (COS) compute instance pattern used by the
# DNS redirector. The VM runs the Tavern container in "builder" mode, mounting
# the host Docker socket (so the Docker executor can build agents) and a
# generated builder config file into the container.
locals {
  # Upstream Tavern URL the builder enrolls against and connects to via gRPC.
  builder_upstream = var.builder_upstream != "" ? var.builder_upstream : "https://${local.oauth_domain}"

  # Enrollment token handed to the builder for first-time enrollment. Prefer a
  # preset token (var.builder_enrollment_token) and fall back to the generated one.
  builder_enrollment_token = var.builder_enrollment_token != "" ? var.builder_enrollment_token : random_password.builder_enrollment.result

  # Mount point for the separate persistent disk backing the builder's
  # Docker build cache (see google_compute_disk.builder_cache).
  builder_cache_dir = "/mnt/disks/builder-cache"

  # Mount the cache disk
  builder_cache_mount_script = <<-EOT
    #! /bin/bash
    set -euo pipefail
    DEVICE=/dev/disk/by-id/google-builder-cache
    MOUNT_POINT=${local.builder_cache_dir}
    mkdir -p "$MOUNT_POINT"
    if ! blkid "$DEVICE" >/dev/null 2>&1; then
      mkfs.ext4 -F "$DEVICE"
    fi
    if ! mountpoint -q "$MOUNT_POINT"; then
      mount "$DEVICE" "$MOUNT_POINT"
    fi
    chmod 0777 "$MOUNT_POINT"
  EOT

  # Builder config rendered to YAML and written onto the VM host via cloud-config.
  builder_config_yaml = yamlencode({
    upstream          = local.builder_upstream
    supported_targets = var.builder_supported_targets
    executor          = "docker"
    identity_file     = "/etc/builder/builder.identity"
    poll_interval     = 5
    cache_dir         = local.builder_cache_dir
  })

  # cloud-config that writes the builder config onto the COS host at /etc/builder.
  # The interior builder YAML is embedded as a multi-line block scalar, so its
  # indentation is preserved correctly inside the cloud-config document.
  builder_user_data_def = "#cloud-config\n\n${yamlencode({
    write_files = [
      {
        path        = "/etc/builder/builder.yaml"
        permissions = "0644"
        content     = local.builder_config_yaml
      }
    ]
  })}"

  # COS container declaration: run the Tavern container in builder mode, mounting
  # the host Docker socket and the builder config directory.
  builder_gce_def = yamlencode({
    spec = {
      containers = [{
        image   = var.tavern_container_image
        command = ["/app/tavern", "builder", "--config", "/etc/builder/builder.yaml"]
        env = [
          { name = "REALM_BUILDER_ENROLLMENT_TOKEN", value = local.builder_enrollment_token },
          { name = "DOCKER_HOST", value = "unix:///var/run/docker.sock" },
          { name = "TAVERN_LOG", value = "prod" },
          { name = "TAVERN_RESOURCE_PREFIX", value = local.resource_prefix },
        ]
        volumeMounts = [
          { name = "dockersock", mountPath = "/var/run/docker.sock" },
          { name = "builderconfig", mountPath = "/etc/builder" },
          { name = "buildercache", mountPath = local.builder_cache_dir },
        ]
      }]
      volumes = [
        { name = "dockersock", hostPath = { path = "/var/run/docker.sock" } },
        { name = "builderconfig", hostPath = { path = "/etc/builder" } },
        { name = "buildercache", hostPath = { path = local.builder_cache_dir } },
      ]
      restartPolicy = "Always"
    }
  })
}

# Hash the builder config so we can force rebuilds on update
resource "terraform_data" "builder_metadata_hash" {
  count = var.builder_enabled ? 1 : 0
  input = sha256("${local.builder_gce_def}-${local.builder_user_data_def}-${local.builder_cache_mount_script}")
}

# Separate persistent disk backing the builder's Docker build cache (see
# builder_cache_dir/builder_cache_mount_script above for why this can't just
# be a directory on the boot disk).
resource "google_compute_disk" "builder_cache" {
  count = var.builder_enabled ? 1 : 0
  name  = "${local.resource_prefix}-builder-cache"
  type  = "pd-balanced"
  zone  = "${var.gcp_region}-b"
  size  = var.builder_cache_disk_size
}

resource "google_compute_instance" "builder" {
  count        = var.builder_enabled ? 1 : 0
  name         = "${local.resource_prefix}-builder"
  machine_type = var.builder_machine_type
  zone         = "${var.gcp_region}-b"

  boot_disk {
    initialize_params {
      image = var.builder_boot_disk_image
      size  = var.builder_boot_disk_size
    }
  }

  attached_disk {
    source      = google_compute_disk.builder_cache[count.index].id
    device_name = "builder-cache"
  }

  network_interface {
    network = "default"
    access_config {}
  }

  metadata = {
    gce-container-declaration = local.builder_gce_def
    user-data                 = local.builder_user_data_def
    startup-script            = local.builder_cache_mount_script
  }

  allow_stopping_for_update = true

  service_account {
    email  = google_service_account.svcbuiltavern_builder.email
    scopes = ["cloud-platform"]
  }

  lifecycle {
    replace_triggered_by = [
      terraform_data.builder_metadata_hash[count.index]
    ]
  }

  depends_on = [
    google_project_iam_member.builder-metricwriter-binding,
    google_project_iam_member.builder-logwriter-binding,
    google_project_service.compute_api,
    google_cloud_run_service.tavern,
  ]
}

output "builder_instance_ip" {
  description = "External IP of the Tavern builder VM, or 'builder disabled' when the builder is not deployed."
  value       = length(google_compute_instance.builder) > 0 ? google_compute_instance.builder[0].network_interface[0].access_config[0].nat_ip : "builder disabled"
}

# Setup auth and domain mappings
resource "google_cloud_run_service_iam_binding" "no-auth-required-redirector" {
  count    = length(local.http_redirectors)
  location = google_cloud_run_service.redirector[count.index].location
  service  = google_cloud_run_service.redirector[count.index].name
  role     = "roles/run.invoker"
  members = [
    "allUsers"
  ]
}

resource "google_cloud_run_domain_mapping" "tavern-domain" {
  count    = var.oauth_domain == "" ? 0 : 1 # Only create mapping if OAUTH is configured
  location = google_cloud_run_service.tavern.location
  name     = var.oauth_domain

  metadata {
    namespace = google_cloud_run_service.tavern.project
  }

  spec {
    route_name = google_cloud_run_service.tavern.name
  }
}
