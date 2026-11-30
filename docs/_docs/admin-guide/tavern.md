---
title: Tavern
tags:
 - Admin Guide
description: Information on managing a Tavern deployment.
permalink: admin-guide/tavern
---

## Overview

Tavern is a teamserver for Realm, providing a UI to control deployments and implants during an engagement. The majority of Tavern's functionality is exposed through a GraphQL API, which is used by both implants and the UI.

If you would like to help contribute to Tavern, please take a look at our [open issues](https://github.com/spellshift/realm/issues?q=is%3Aopen+is%3Aissue+label%3Atavern).

## Deployment

This section will walk you through deploying a production-ready instance of Tavern to GCP. If you're just looking to play around with Tavern, feel free to run the [docker image (spellshift/tavern:latest)](https://hub.docker.com/r/spellshift/tavern) locally.

### 1. Create a GCP Project

Navigate to the [GCP Console](https://console.cloud.google.com/) and [create a new GCP project](https://console.cloud.google.com/projectcreate).
![assets/img/tavern/deploy/create-gcp-project.png](/assets/img/admin-guide/tavern/deploy/create-gcp-project.png)

Make a note of the created Project ID as you'll need that in a later step
![assets/img/tavern/deploy/gcp-project-info.png](/assets/img/admin-guide/tavern/deploy/gcp-project-info.png)

### 2. Setup OAuth (Optional)

_Note: These setup instructions assume you own a domain which you would like to host Tavern at._

If you want to configure OAuth for your Tavern Deployment, navigate to the [GCP OAuth Consent Screen](https://console.cloud.google.com/apis/credentials/consent) and create a new External consent flow. **If you do not configure OAuth, Tavern will not perform any authentication or authorization for requests.**

![assets/img/tavern/deploy/gcp-new-oauth-consent.png](/assets/img/admin-guide/tavern/deploy/gcp-new-oauth-consent.png)

Provide details that users will see when logging into Tavern, for example:

* App Name: "Tavern"
* User Support Email: "<YOUR_EMAIL@EXAMPLE.COM>"
* App Logo: Upload something cool if you'd like, but then you'll need to complete a verification process.
* App Domain: "<https://tavern.mydomain.com/>"
* Authorized Domains: "mydomain.com"
* Developer Contact Information: "<YOUR_EMAIL@EXAMPLE.COM>"

Add the ".../auth/userinfo.profile" scope, used by Tavern to obtain user names and photourls.
![assets/img/tavern/deploy/gcp-oauth-scope.png](/assets/img/admin-guide/tavern/deploy/gcp-oauth-scope.png)

Next, add yourself as a "Test User". **Until you publish your app, only test users may complete the OAuth consent flow.** If you didn't select any options that require verification, you may publish your app now (so you won't need to allowlist the users for your application).

Navigate to the [Credentials Tool](https://console.cloud.google.com/apis/credentials) and select "Create Credentials" -> "OAuth client ID". Be sure to add an "Authorized redirect URI" so that the consent flow redirects to the appropriate Tavern endpoint. For example "mydomain.com/oauth/authorize". Save the resulting Client ID and Client secret for later.
![assets/img/tavern/deploy/oauth-new-creds.png](/assets/img/admin-guide/tavern/deploy/oauth-new-creds.png)

Next, configure a CNAME record for the domain you'd like to host Tavern at (e.g. "tavern.mydomain.com") to point to "ghs.googlehosted.com.".
![assets/img/tavern/deploy/google-dns-cname.png](/assets/img/admin-guide/tavern/deploy/google-dns-cname.png)

And that's it! In the below sections on deployment, please ensure you properly configure your OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, and OAUTH_DOMAIN to ensure Tavern is properly configured.

#### Multi-tenant deployments: the OAuth proxy (dev only)

**This is an internal development tool, not a supported production setup.**

Google OAuth clients can't have redirect URIs managed via an API/Terraform and don't support wildcards, so registering every Tavern deployment's domain by hand doesn't scale. The `oauthproxy` service (image `ghcr.io/spellshift/realm/oauthproxy`) is a small Cloud Run app that owns one shared Google OAuth client with a single redirect URI (its own `/oauth/callback`) and relays the verified identity back to whichever Tavern started the login.

Create the signing-key secret container (which `oauthproxy` populates with an Ed25519 key on first boot), store the Google OAuth client secret in Secret Manager, grant the Cloud Run service account access to both, and deploy the proxy once:

```sh
# 1. Create the signing-key secret container (replace "oauthproxy" if OAUTH_PROXY_RESOURCE_PREFIX is customized)
#    and store the Google OAuth client secret:
gcloud secrets create oauthproxy-REALM_tavern_ed25519_private_key \
  --project=<PROXY_PROJECT_ID> --replication-policy=automatic
printf '%s' '<OAUTH_CLIENT_SECRET>' | gcloud secrets create oauthproxy-client-secret \
  --project=<PROXY_PROJECT_ID> --replication-policy=automatic --data-file=-

# 2. Grant the Cloud Run service account access to read/write the signing key and read the client secret:
gcloud secrets add-iam-policy-binding oauthproxy-REALM_tavern_ed25519_private_key \
  --project=<PROXY_PROJECT_ID> \
  --member="serviceAccount:<CLOUD_RUN_SA>" --role="roles/secretmanager.secretAccessor"
gcloud secrets add-iam-policy-binding oauthproxy-REALM_tavern_ed25519_private_key \
  --project=<PROXY_PROJECT_ID> \
  --member="serviceAccount:<CLOUD_RUN_SA>" --role="roles/secretmanager.secretVersionAdder"
gcloud secrets add-iam-policy-binding oauthproxy-client-secret \
  --project=<PROXY_PROJECT_ID> \
  --member="serviceAccount:<CLOUD_RUN_SA>" --role="roles/secretmanager.secretAccessor"

# 3. Deploy the proxy:
gcloud run deploy oauthproxy \
  --project=<PROXY_PROJECT_ID> --region=<REGION> \
  --service-account=<CLOUD_RUN_SA> \
  --image=ghcr.io/spellshift/realm/oauthproxy:edge \
  --allow-unauthenticated \
  --set-env-vars='OAUTH_CLIENT_ID=<OAUTH_CLIENT_ID>,OAUTH_PROXY_DOMAIN=<PROXY_DOMAIN>,GCP_PROJECT_ID=<PROXY_PROJECT_ID>,OAUTH_PROXY_ALLOWED_SUFFIXES=*-tavern-<TENANT_PROJECT_NUMBER>.<TENANT_REGION>.run.app' \
  --set-secrets=OAUTH_CLIENT_SECRET=oauthproxy-client-secret:latest
```

Register `https://<PROXY_DOMAIN>/oauth/callback` as the Authorized redirect URI on the Google OAuth client, then deploy each Tavern with `oauth_proxy_url=https://<PROXY_DOMAIN>` (`oauth_client_id`/`oauth_client_secret` are not needed, and `oauth_domain` is optional: it defaults to the deployment's Cloud Run URL, `<resource_prefix>-tavern-<project number>.<region>.run.app`). The proxy only accepts return URLs of the form `https://<tenant>/oauth/complete`, and each login assertion is only valid for the Tavern that started the login. By default `OAUTH_PROXY_ALLOWED_SUFFIXES` is scoped to `*-tavern-749076704275.us-east4.run.app`; when deploying for another GCP project or region, you must set `OAUTH_PROXY_ALLOWED_SUFFIXES` (comma-separated exact hosts, dot-prefixed multi-label domain suffixes, or leading-`*` single-label wildcards, such as `*-tavern-<TENANT_PROJECT_NUMBER>.<TENANT_REGION>.run.app`). When passing multiple comma-separated patterns via `gcloud --set-env-vars`, use gcloud's custom delimiter syntax (e.g. `--set-env-vars='^:^...'`) or `--env-vars-file`.

### 3. Google Cloud CLI

Follow [these instructions](https://cloud.google.com/sdk/docs/install) to install the gcloud CLI. This will enable you to quickly obtain credentials that terraform will use to authenticate. Alternatively, you may create a service account (with appropriate permissions) and obtain [Application Default Credentials](https://cloud.google.com/sdk/gcloud/reference/auth/application-default) for it. See [these Authentication Instructions](https://registry.terraform.io/providers/hashicorp/google/latest/docs/guides/provider_reference#authentication) for more information on how to configure GCP authentication for Terraform.

After installing the gcloud CLI, run `gcloud auth application-default login` to obtain Application Default Credentials.

### 4. Terraform

1. Follow [these instructions](https://developer.hashicorp.com/terraform/tutorials/aws-get-started/install-cli) to install the Terraform CLI.
2. Clone [the repo](https://github.com/spellshift/realm) and navigate to the `terraform` directory.
3. Checkout the latest stable release `git checkout -b latest $(git tag | tail -1)`
4. Run `terraform init` to install the Google provider for terraform.
5. Run `terraform apply -var="gcp_project=<PROJECT_ID>" -var="oauth_client_id=<OAUTH_CLIENT_ID>" -var="oauth_client_secret=<OAUTH_CLIENT_SECRET>" -var="oauth_domain=<OAUTH_DOMAIN>" -var="tavern_container_image=spellshift/tavern:$(git tag | tail -1)"` to deploy Tavern!

**Example:**

```sh
terraform apply -var="gcp_project=new-realm-deployment" -var="oauth_client_id=12345.apps.googleusercontent.com" -var="oauth_client_secret=ABCDEFG" -var="oauth_domain=test-tavern.redteam.toys" -var="tavern_container_image=spellshift/tavern:$(git tag | tail -1)"
```

After terraform completes successfully, head to the [DNS mappings for Cloud Run](https://console.cloud.google.com/run/domains) and wait for a certificate to successfully provision. This may take a while, so go enjoy a nice cup of coffee ☕

After your certificate has successfully provisioned, it may still take a while (e.g. an hour or two) before you are able to visit Tavern using your custom OAuth Domain (if configured).

#### Builder enrollment token

An admin can generate a one-time token from **Admin → Builders → Enroll builder**. On the builder host, from the Realm project root, run the command shown on that page. For a token supplied through another secure channel, run:

```sh
REALM_BUILDER_ENROLLMENT_TOKEN='<token>' go run ./tavern builder
```

Without `--config`, the builder connects to `http://127.0.0.1:8000`, saves its identity as `builder.identity` in the working directory, supports Linux and Windows, uses Docker, and polls every five seconds. An optional YAML file overrides only the fields you set:

```yaml
upstream: https://tavern.example.com
identity_file: builder.identity
supported_targets: [linux, windows]
executor: docker
poll_interval: 5
```

Run it with `go run ./tavern builder --config /path/to/builder.yaml`. A relative `identity_file` in YAML resolves relative to the YAML file; without YAML it resolves from the working directory. `--executor docker` or `--executor local` overrides the YAML executor. Keep the saved identity file on the builder host for future starts, which do not need the enrollment token.

Terraform creates one stable, one-time builder enrollment token and passes it to Tavern as `REALM_BUILDER_ENROLLMENT_TOKENS`. Retrieve the raw token from the Terraform directory when you are ready to enroll a builder:

```sh
terraform output -raw builder_enrollment_token
```

Hand one token to the builder operator through a secure channel. Set it on the builder as `REALM_BUILDER_ENROLLMENT_TOKEN` for its first connection, then remove it after the builder saves its identity file. The token is consumed on successful enrollment. Terraform state and Cloud Run configuration contain the raw token, so restrict access to both.

The Terraform token stays the same across applies. With a persistent database, reapplying or restarting Tavern does not make a consumed token usable again; the Terraform deployment uses MySQL for this. To enroll another builder, explicitly rotate the token with `terraform apply -var-file=deployment.tfvars -replace=random_password.builder_enrollment`, using the same variable file as the original deployment. If you supplied values through `-var` or `TF_VAR_*` instead, supply those same values during rotation. Then retrieve the new output and hand it to that builder. Rotation adds the new token to Tavern; it does not revoke an unused old token already stored in Tavern. Revoke an unused old token from Tavern's database if needed.

For a manual deployment, set `REALM_BUILDER_ENROLLMENT_TOKENS` on Tavern to a comma-separated list of raw tokens. Tavern trims whitespace around each item and rejects blank items. It stores only token hashes in its database and seeds missing hashes at startup. Use a persistent database to preserve consumed-token state across restarts. Tavern's default in-memory SQLite database loses that state on restart, allowing configured tokens to be seeded again. Keep raw tokens out of logs and share each token only with its intended builder.

### Builder VM

Terraform can deploy a dedicated builder VM alongside Tavern using the same Container-Optimized OS (COS) compute instance pattern used by the DNS redirector. The VM runs the Tavern container in `builder` mode as a background task, so it continuously polls Tavern for build tasks. This is the recommended way to run a persistent builder in GCP.

The builder VM:

* Runs on COS (`cos-stable`) with `restartPolicy: Always`, so the builder container is restarted automatically.
* Mounts the host Docker socket (`/var/run/docker.sock`) into the container so the builder's Docker executor can build agents, and mounts a generated builder config directory at `/etc/builder`.
* Receives the enrollment token via the `REALM_BUILDER_ENROLLMENT_TOKEN` environment variable, so it enrolls itself on first boot (generating its mTLS identity) without manual intervention.
* Connects to Tavern at `builder_upstream` (defaulting to the Tavern Cloud Run URL, or the OAuth domain when configured).

The generated builder config is written to `/etc/builder/builder.yaml` on the VM and looks like:

```yaml
upstream: https://tavern.example.com
supported_targets:
  - linux
  - windows
executor: docker
identity_file: /etc/builder/builder.identity
poll_interval: 5
```

To disable the builder VM (for example when running builders elsewhere), set `builder_enabled=false`. To enroll an additional builder, rotate the enrollment token as described above and hand the new value to the new builder.

#### CLI Variables

|Name|Required|Description|
|----|--------|-----------|
|gcp_project|Yes|Project ID of the GCP Project created in step 1.|
|gcp_region|No|Region to deploy to.|
|resource_prefix|No|Six-character prefix for GCP resource names to support multiple Tavern instances in the same project. Defaults to `tavern`.|
|mysql_user|No|The MySQL user to create and connect with.|
|mysql_passwd|No|The MySQL password to set and connect with. Autogenerated by default. |
|mysql_dbname|No|MySQL Database to create and connect to.|
|mysql_tier|No|The type of instance to run the Cloud SQL Database on.|
|oauth_client_id|Only if OAuth is configured directly (not via oauth_proxy_url)|The OAuth ClientID Tavern will use to connect to the IDP (Google).|
|oauth_client_secret|Only if OAuth is configured directly (not via oauth_proxy_url)|The OAuth Client Secret Tavern will use to connect to the IDP (Google).|
|oauth_domain|Only if OAuth is configured directly (not via oauth_proxy_url); defaults to the Cloud Run URL when using oauth_proxy_url|The OAuth Domain that the IDP should redirect to e.g. tavern.mydomain.com (should be the domain you set a CNAME record for while configuring OAuth).|
|oauth_proxy_url|No|URL of a shared [oauthproxy](#multi-tenant-deployments-the-oauth-proxy-dev-only) deployment, used instead of oauth_client_id/oauth_client_secret (dev only).|
|min_scale|No|The minimum number of containers to run, if set to 0 you may see cold boot latency.|
|max_scale|No|The maximum number of containers to run.|
|tavern_container_image|No|Override the default tavern image with a custom one. You can use spellshift/tavern:edge to use the latest image.|
|builder_enabled|No|Deploy the Tavern builder VM. Set to `false` to skip builder deployment. Defaults to `true`.|
|builder_machine_type|No|Machine type for the builder VM. Defaults to `f1-micro`.|
|builder_boot_disk_image|No|Boot disk image for the builder VM (COS). Defaults to `cos-stable-121-18867-294-134`.|
|builder_boot_disk_size|No|Boot disk size in GB for the builder VM. Defaults to `10`.|
|builder_upstream|No|Upstream Tavern URL the builder enrolls against. Defaults to the Tavern Cloud Run URL (or the OAuth domain when configured).|
|builder_supported_targets|No|Platforms the builder compiles for. Defaults to `[linux, windows]`.|
|builder_enrollment_token|No|Sensitive. Preset the builder enrollment token. If empty, the generated token (output `builder_enrollment_token`) is used for both Tavern and the builder VM.|

### Manual Deployment Tips

Below are some deployment gotchas and notes that we try to address with Terraform, but can be a bit tricky if trying to deploy Tavern manually.

* MySQL version 8.0 must be started with the flag `default_authentication_plugin=caching_sha2_password` for authentication to work properly. A new user must be created for authentication.
* When running in CloudRun, it's best to connect to CloudSQL via a unix socket (so ensure the `MYSQL_NET` env var is set to "unix" ).
  * After adding a CloudSQL connection to your CloudRun instance, this unix socket is available at `/cloudsql/<CONNECTION_STRING>` (e.g. `/cloudsql/realm-379301:us-east4:tavern-db`).
* You must create a new database in your CloudSQL instance before launching Tavern and ensure the `MYSQL_DB` env var is set accordingly.

## Redirectors

By default Tavern only supports gRPC connections directly to the server. To enable additional protocols or additional IPs/domain names in your callbacks, utilize Tavern redirectors which receive traffic using a specific protocol (like HTTP/1.1 or DNS) and then forward it to an upstream Tavern server over gRPC.

### Redirector enrollment tokens

Tavern accepts one-time redirector enrollment tokens from the `REALM_REDIRECTOR_ENROLLMENT_TOKENS` environment variable (a comma-separated list) or the admin-only `createRedirectorEnrollmentToken` GraphQL mutation. A redirector can exchange one token and an Ed25519 CSR at `POST /auth/redirector/enroll` for a signed certificate and stable redirector ID. The request also supplies its transport and DNS domains.

Tavern commits the new identity and consumes the token before sending the HTTP response. If the response is lost before the certificate is saved, that token cannot recover the certificate or enroll again. Issue a fresh token and repeat enrollment; the original redirector record remains offline. Keep token use single-use even when the client cannot confirm whether enrollment succeeded.

Built-in redirectors remain unmanaged unless started with `--managed`. For a standalone deployment, set `REALM_REDIRECTOR_ENROLLMENT_TOKEN` and pass each served domain, a Tavern URL, and a persistent identity file:

```sh
REALM_REDIRECTOR_ENROLLMENT_TOKEN='<token>' tavern redirector --managed --transport http1 --domain c2.example.com --management-url https://tavern.example.com --identity-file /var/lib/realm/redirector.json tavern.example.com
```

The token is exchanged only when the identity is absent. The redirector then signs a fresh timestamp with its certificate key and checks in every minute; Tavern records `last_seen_at`. An existing identity can start without the token. Before opening an inbound listener, a managed redirector waits for a successful check-in to learn its persisted enabled state. If Tavern is unavailable during restart, ingress stays closed until check-in succeeds or startup is cancelled. Once running, a failed check-in retains the last known state in memory. For replicas, pass `--identity-secret projects/PROJECT/secrets/SECRET` instead of `--identity-file` and grant the deployment service account Secret Manager access and version-add rights. All replicas using that secret share one redirector record. The redirector needs the token only for initial enrollment, though Terraform continues to provide it to restarted replicas until it is rotated.

Managed redirectors require `--management-url` when the forwarding upstream is a bare gRPC `host:port` address. If the forwarding upstream is already an `http://` or `https://` Tavern URL, it also serves as the default management URL. When an enrollment request returns 401, a replica waits up to two minutes for the shared identity and does not submit the token again. If no identity appears, startup fails with an error so the token and shared store can be checked.

Terraform enables managed mode for its built-in redirectors. It creates one dedicated service account, one `resource_prefix`-namespaced identity secret (`${local.resource_prefix}-redirector-identity-...`, accessible only by that deployment's service account), and one generated enrollment token per logical deployment. Supply `redirector_enrollment_tokens` as a list if you manage tokens externally; its order is HTTP/gRPC services, the combined DNS VM (if present), ICMP VMs, then QUIC VMs. Tokens must be unique, 32 to 4096 characters long with no whitespace or commas, and the list length must match the deployment count. Terraform marks token values sensitive but retains them in its state; Tavern stores only token hashes in its database.

Terraform keys generated tokens and identity secrets by transport and domain, so reordering the redirector list does not move an existing identity to another deployment. An already applied index-based PR2 deployment needs a deliberate identity migration: copy each existing secret's identity payload to its new keyed secret before switching redirectors, since the old enrollment token cannot be redeemed again. Cloud Run redirectors allocate CPU between requests for periodic check-ins while an instance is running. The existing `min_scale` setting still controls whether Cloud Run may scale the service to zero.

### Available Redirectors

Realm includes five built-in redirector implementations:

- **`grpc`** - Direct gRPC passthrough redirector
- **`http1`** - HTTP/1.1 to gRPC redirector
- **`quic`** - UDP-based QUIC redirector
- **`dns`** - DNS to gRPC redirector
- **`icmp`** - ICMP Echo to gRPC redirector

The Imix `tcp_bind` transport is used for agent chaining and listens on the agent itself, so it has no Tavern redirector. See [TCP Bind transport](/user-guide/imix#tcp_bind).

### Basic Usage

List available redirectors:

```bash
tavern redirector list
```

Start a redirector:

```bash
tavern redirector --transport <TRANSPORT> --listen <LISTEN_ADDR> <UPSTREAM_GRPC_ADDR>
```

### QUIC Redirector

The QUIC redirector accepts UDP-based QUIC traffic from agents and forwards it to an upstream gRPC server.

```bash
# Start QUIC redirector on UDP port 8443
tavern redirector --transport quic --listen ":8443" localhost:8000
```

Unlike some of the other redirectors (such as HTTP/1.1 or DNS), the QUIC redirector supports bidirectional streaming, enabling features such as SOCKS5 proxies or interactive reverse shells. It will generate a self-signed TLS certificate if none is provided.

### HTTP/1.1 Redirector

The HTTP/1.1 redirector accepts HTTP/1.1 traffic from agents and forwards it to an upstream gRPC server.

```bash
# Start HTTP/1.1 redirector on port 8080
tavern redirector --transport http1 --listen ":8080" localhost:8000
```

### DNS Redirector

The DNS redirector tunnels C2 traffic through DNS queries and responses, providing a covert communication channel. It supports TXT, A, and AAAA record types.

```bash
# Start DNS redirector on UDP port 53 for domain c2.example.com
tavern redirector --transport dns --listen "0.0.0.0:53?domain=c2.example.com" localhost:8000

# Support multiple domains
tavern redirector --transport dns --listen "0.0.0.0:53?domain=c2.example.com&domain=backup.example.com" localhost:8000
```

**DNS Configuration Requirements:**

1. Configure your DNS server to delegate queries for your C2 domain to the redirector IP
2. Or run the redirector as your authoritative DNS server for the domain
3. Ensure UDP port 53 is accessible

**Server Behavior:**

- **Benign responses**: Non-C2 queries to A records return `0.0.0.0` instead of NXDOMAIN to avoid breaking recursive DNS lookups (e.g., when using Cloudflare as an intermediary)
- **Conversation tracking**: The server tracks up to 200,000 concurrent conversations
- **Timeout management**: Conversations timeout after 15 minutes of inactivity (reduced to 5 minutes when at capacity)
- **Maximum data size**: 50MB per request

See the [DNS Transport Configuration](/user-guide/imix#dns-transport-configuration) section in the Imix user guide for more details on agent-side configuration.

### ICMP Redirector

The ICMP redirector tunnels C2 traffic through ICMP Echo Request/Reply packets.

```bash
# Start ICMP redirector, listening on all interfaces
tavern redirector --transport icmp --listen 0.0.0.0 http://localhost:8000
```

**Host Configuration Requirements:**

Before starting the ICMP redirector, the Linux kernel's automatic ICMP echo reply must be disabled. Without this, the kernel responds to incoming ICMP echo requests by mirroring the payload back to the sender before the user-space redirector can act. Agents receive this kernel reply first and parse their own request payload as a response, breaking the protocol.

```bash
echo 1 | sudo tee /proc/sys/net/ipv4/icmp_echo_ignore_all
```

The redirector will refuse to start if this is not set. To make the setting persistent across reboots:

```bash
echo "net.ipv4.icmp_echo_ignore_all = 1" | sudo tee -a /etc/sysctl.conf
sysctl -p
```

**Other requirements:**

- Must run as root (raw ICMP sockets require `CAP_NET_RAW`)
- Not supported on Windows hosts

### gRPC Redirector

The gRPC redirector provides a passthrough for gRPC traffic, useful for deploying multiple Tavern endpoints or load balancing.

```bash
# Start gRPC redirector on port 9000
tavern redirector --transport grpc --listen ":9000" localhost:8000
```

## Configuration

### Webserver

By default, Tavern will listen on `0.0.0.0:8000`. If you ever wish to change this bind address then simply supply it to the `HTTP_LISTEN_ADDR` environment variable.

### Logging & Auditing

Tavern uses a hierarchical, subsystem-aware structured logger controlled by `--log` (or `TAVERN_LOG`) across `tavern`, `tavern redirector`, and `tavern builder`.

* **Release & Container Default (`prod`)**: Official releases and Docker images compile with `-X main.DefaultLogSpec=prod`. The `prod` preset outputs single-line JSON compatible with Google Cloud Logging (`severity`, `logging.googleapis.com/trace`, `logging.googleapis.com/spanId`, `logging.googleapis.com/sourceLocation`), includes `tavern_id` instance attribution and GraphQL `raw_query` fields, and enables `INFO` across all subsystems (including per-request ingress access logs and semantic `audit.*` events).
* **Local Source Default (`dev`)**: Running from source (`go run ./tavern`) defaults to the `dev` preset, which renders human-readable text logs at `INFO` while quieting high-volume ingress access logs (`http.access`, `graphql.*`, `grpc.access`) to `WARN`.

| Env Var / Flag | Description | Default | Required |
| -------------- | ----------- | ------- | -------- |
| `TAVERN_LOG` / `--log` | Named preset (`prod`, `dev`) and/or comma-separated `<subsystem>` (shorthand for `<subsystem>=debug`) or `<subsystem>=<level>` filter rules (`trace`, `debug`, `info`, `warn`, `error`, `off`). | `prod` (release) / `dev` (source) | No |
| `TAVERN_LOG_FORMAT` / `--log-format` | Override log serialization format (`text` or `json`). | Preset default | No |
| `TAVERN_AUDIT_FILE` | Optional file path that tees all semantic `audit.*` records as append-only JSONL regardless of the console `--log` filter. | Disabled | No |

*Legacy environment variables (`ENABLE_DEBUG_LOGGING`, `ENABLE_JSON_LOGGING`, `ENABLE_INSTANCE_ID_LOGGING`, `ENABLE_GRAPHQL_RAW_QUERY_LOGGING`) remain supported for backwards compatibility when `TAVERN_LOG` and `TAVERN_LOG_FORMAT` are unset.*

#### Subsystem Filter Examples

Filter directives are evaluated left-to-right on dot-separated subsystem prefixes:

```bash
# Production JSON logging (default in containers/releases)
tavern --log=prod

# Focus exclusively on portal subsystems at DEBUG (shorthand for --log=portals=debug; unmatched subsystems default to ERROR)
TAVERN_LOG=portals go run ./tavern
go run ./tavern --log=portals

# Combine a preset with targeted subsystem overrides
tavern --log=prod,c2=debug,portals.ssh=trace

# Enable per-request HTTP & GraphQL logs during local development
go run ./tavern --log=dev,http.access=info,graphql=info

# Run a redirector or builder with subsystem debug logging
tavern redirector --log=redirectors --transport http1 --listen :8080 localhost:8000
tavern builder --log=builder --config builder.yaml
```

#### Request Correlation (`X-Trace-ID` & `X-Request-ID`)

Every HTTP, WebSocket, GraphQL, MCP, and gRPC request is assigned a 128-bit `trace_id` and 64-bit `request_id`:

* Incoming W3C `traceparent`, `X-Cloud-Trace-Context`, `X-Trace-ID`, and `X-Request-ID` headers (and gRPC metadata equivalents) are honored automatically; missing identifiers are generated at ingress.
* HTTP responses echo `X-Trace-ID` and `X-Request-ID` headers, and gRPC responses echo `x-trace-id` and `x-request-id` metadata.
* Redirectors propagate trace metadata upstream so edge redirector logs and Tavern server logs share the same `trace_id`.

#### Semantic Audit Trail

Security-sensitive and operator actions (`audit.auth`, `audit.quest`, `audit.shell`, `audit.portal`, `audit.cdn`, `audit.c2`, `audit.host`, `audit.mcp`, `audit.builder`, `audit.admin`) emit structured audit events with automatic secret redaction (`[REDACTED]`):

1. Emitted to the primary log stream (`log_kind="audit"`, `audit_action`, `audit_outcome`) for ingestion into Google Cloud Logging or other log collectors.
2. Optionally mirrored to `TAVERN_AUDIT_FILE` as JSONL.

### Metrics

By default, Tavern does not export metrics. You may use the below environment configuration variables to enable [Prometheus](https://prometheus.io/docs/introduction/overview/) metric collection. These metrics become available at the "/metrics" endpoint configured. These metrics are hosted on a separate HTTP server such that it can be restricted to localhost (default). This is because the endpoint is unauthenticated, and would leak sensitive information if it was accessible.

| Env Var | Description | Default | Required |
| ------- | ----------- | ------- | -------- |
| ENABLE_METRICS | Set to any value to enable the "/metrics" endpoint. | Disabled | No |
| HTTP_METRICS_LISTEN_ADDR | Listen address for the metrics HTTP server, it must be different than the value of `HTTP_LISTEN_ADDR`. | `127.0.0.1:8000` | No |

### Secrets

By default, Tavern wants to use a GCP KMS for secrets management. The secrets engine is used to generate keypairs when communicating with agents.
If you're running locally make sure to set the secrets manager to a local file path using:

```bash
SECRETS_FILE_PATH="/tmp/secrets" go run ./tavern/
```

### MySQL

By default, Tavern operates an in-memory SQLite database. To persist data, a MySQL backend is supported. In order to configure Tavern to use MySQL, the `MYSQL_ADDR` environment variable must be set to the `host[:port]` of the database (e.g. `127.0.0.1`, `mydb.com`, or `mydb.com:3306`). You can reference the [mysql.Config](https://pkg.go.dev/github.com/go-sql-driver/mysql#Config) for additional information about Tavern's MySQL configuration.

The following environment variables are currently supported for additional MySQL Configuration:

| Env Var | Description | Default | Required |
| ------- | ----------- | ------- | -------- |
| MYSQL_ADDR| Address of the MySQL server (e.g. `host[:port]`) | N/A | **_Yes_** |
| MYSQL_NET| Network type (e.g. unix) | tcp | No |
| MYSQL_USER| User to authenticate with | root | No |
| MYSQL_PASSWD| Password to authenticate with | no password | No |
| MYSQL_DB| Name of the database to use | tavern | No |
| MYSQL_MAX_IDLE_CONNS | Integer value of max idle mysql connections to keep open | 10 | No |
| MYSQL_MAX_OPEN_CONNS | Integer value of max mysql connections to open | 100 | No |
| MYSQL_MAX_CONN_LIFETIME | Integer value of max mysql connection lifetime (in seconds) | 3600 | No |

Here is an example of running Tavern locally with a MySQL backend:

```sh
MYSQL_USER="admin" MYSQL_ADDR="127.0.0.1:3306" go run ./tavern
```

When no value is set for `MYSQL_ADDR`, the default SQLite backend is used:

```sh
MYSQL_USER="admin" go run ./tavern/
```

### OAuth

By default, user authentication is disabled for Tavern. This means that anyone can login and be granted a session. To restrict who is able to access your deployment, Tavern supports OAuth configuration (using [Google OAuth](https://developers.google.com/identity/protocols/oauth2)).

To obtain a client_id and a client_secret for Google OAuth, please follow [their instructions](https://developers.google.com/identity/sign-in/web/sign-in#create_authorization_credentials) to create an application.

The following environment variables are required for OAuth Configuration:

| Env Var | Description |
| ------- | ----------- |
| OAUTH_CLIENT_ID | The [OAuth client_id](https://www.oauth.com/oauth2-servers/client-registration/client-id-secret/) Tavern will use to communicate with an identity provider (Google) |
| OAUTH_CLIENT_SECRET | The [OAuth client_secret](https://www.oauth.com/oauth2-servers/client-registration/client-id-secret/) Tavern will use to authenticate to an identity provider (Google) |
| OAUTH_DOMAIN | The domain Tavern is being hosted at, that the identity provider (Google) should redirect users to after completing the consent flow |

For dev deployments, set `OAUTH_PROXY_URL` instead of `OAUTH_CLIENT_ID`/`OAUTH_CLIENT_SECRET` to route OAuth through a centralized [oauthproxy](#multi-tenant-deployments-the-oauth-proxy-dev-only) deployment — `OAUTH_DOMAIN` is still required in this mode (Terraform sets it automatically from the Cloud Run URL if `oauth_domain` is unset). `OAUTH_PROXY_URL` must use https (http is only allowed for loopback hosts).

Here is an example of running Tavern locally with OAuth configured:

```sh
OAUTH_CLIENT_ID=123 OAUTH_CLIENT_SECRET=456 OAUTH_DOMAIN=127.0.0.1 go run ./tavern
```

When no OAuth configuration is provided, authentication is disabled:

```sh
go run ./tavern
```

When partial OAuth configuration is provided, Tavern will error. This is to protect against inadvertently starting Tavern with authentication disabled.

```sh
OAUTH_CLIENT_ID=123 go run ./tavern
```

#### How it Works

Tavern hosts two endpoints to support OAuth:

* A login handler (`/oauth/login`) which redirects users to Google's OAuth consent flow
  * This endpoint sets a JWT cookie for the user, such that the [OAuth state parameter](https://auth0.com/docs/secure/attack-protection/state-parameters#csrf-attacks) can safely be verified later to prevent against CSRF attacks
  * Currently the keys used to sign and verify JWTs are generated at server start, meaning if the server is restarted while a user is in the middle of an OAuth flow, it will fail and the user will need to restart the flow
* An authorization handler (`/oauth/authorize`) which users are redirected to by Google after completing Google's OAuth consent flow
  * This handler is responsible for obtaining a user's profile information from Google using an OAuth access token, and creates the user's account if it does not exist yet

##### Trust on First Use

Tavern supports a Trust on First Use (TOFU) authentication model, meaning the first user to successfully authenticate will be granted admin permissions. Subsequent users that login will have accounts created, but will require activation before they can interact with any Tavern APIs. Only admin users may activate other users.

##### CLI Application Authentication

Tavern supports `access_tokens` in place of a session cookie for authentication, intended for use by CLI applications that require authenticated access to the Tavern API. Currently, we only support Golang clients via the provided `realm.pub/tavern/cli/auth` package. This package relies on the user's existing browser session (requiring OAuth) to relay authentication credentials (an `access_token`) to the application. Your CLI package may wish to cache these credentials securely to avoid unnecessary reauthentication. Here is an example of using this package:

```golang
package main

import (
 "context"
 "fmt"
 "net/http"
 "time"

 "github.com/pkg/browser"
 "realm.pub/tavern/cli/auth"
)

func main() {
 // Set Timeout (includes time for user login via browser)
 ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
 defer cancel()

 // Setup your Tavern URL (e.g. from env vars)
 tavernURL := "http://127.0.0.1:8000"

 // Configure Browser (uses the default system browser)
 browser := auth.BrowserFunc(browser.OpenURL)

 // Open Browser and Obtain Access Token (via 127.0.0.1 redirect)
 token, err := auth.Authenticate(ctx, browser, tavernURL)
 if err != nil {
  panic(err)
 }

 // Example Tavern HTTP Request
 req, err := http.NewRequest(http.MethodGet, fmt.Sprintf("%s/status", tavernURL), nil)
 if err != nil {
  panic(err)
 }

 // Authenticate Request
 token.Authenticate(req)

 // Send the request etc...
}
```

If you require authenticated access to the Tavern API outside of Golang, you may implement something similar to what this package does under the hood. **THIS IS NOT SUPPORTED**. We highly recommend relying on the provided Golang package instead, as our Authentication API may change and cause outages for your application.

### Test Data

Running Tavern with the `ENABLE_TEST_DATA` environment variable set will populate the database with test data. This is useful for UI development, testing, or just interacting with Tavern and seeing how it works.

```sh
ENABLE_TEST_DATA=1 go run ./tavern
```

### Default Tomes

Running Tavern with the `DISABLE_DEFAULT_TOMES` environment variable set will disable uploading the default tomes. This is useful if they are unnecessary, or if you have a custom fork of them available somewhere for import.

```sh
DISABLE_DEFAULT_TOMES=1 go run ./tavern
```

### PPROF

Running Tavern with the `ENABLE_PPROF` environment variable set will enable performance profiling information to be collected and accessible. This should never be set for a production deployment as it will be unauthenticated and may provide access to sensitive information, it is intended for development purposes only. Read more on how to use `pprof` with tavern in the [Developer Guide](/dev-guide/tavern#performance-profiling).

## Tavern docker image tags explained

Tavern publishes a couple different images.
- `vX.Y.Z` is a semver style version string. Each Realm release creates a git tag and container image .
- `edge` & `main` are the latest version of tavern in the git repos main branch. These two exist for developers to deploy the latest changes and coerce terraform into deploying upgrades as needed.
- `sha-<hash>` represents the specific container per a git commit to main. The hash will match the git commit hash as well this can be verified in the docker build workflow logs.

## Build and publish tavern container

If you want to deploy tavern without using the published version you'll have to build and publish your own container.

### Build your container

```bash
cd ./realm
docker build --tag tavern:dev --file ./docker/tavern.Dockerfile .
```

### Publish your container to docker hub

If you haven't before [sign-up for a docker hub account](https://hub.docker.com/signup) and login with the CLI `docker login`

```bash
docker tag tavern:dev <YOUR_DOCKER_HUB_USERNAME>/tavern:dev
docker push <YOUR_DOCKER_HUB_USERNAME>/tavern:dev
```

### Specify your container during terraform deploy

```bash
terraform apply -var="gcp_project=<PROJECT_ID>" -var="oauth_client_id=<OAUTH_CLIENT_ID>" -var="oauth_client_secret=<OAUTH_CLIENT_SECRET>" -var="oauth_domain=<OAUTH_DOMAIN>" -var="tavern_container_image=<YOUR_DOCKER_HUB_USERNAME>/tavern:dev"
```

## GraphQL API

### Playground

If you'd like to explore the Graph API and try out some queries, head to the `/playground` endpoint of your Tavern deployment. This endpoint exposes an interactive playground for you to experiment with GraphQL queries. Currently, this is used to fill gaps between developed backend functionality and in-development frontend functionality.

![/assets/img/admin-guide/tavern/graphiql.png](/assets/img/admin-guide/tavern/graphiql.png)

Within the GraphIQL Playground, you'll be able to access documentation on the various queries and mutations available to you. For example, the `updateUser` mutation is useful for activating new users and granting admin privileges to others.

#### List shells

```graphql
query shells {
  shells {
    edges {
      node {
        id
        beacon {
          id
          host {
            name
          }
        }
      }
    }
  }
}
```

#### Create an asset link

```graphql
mutation tempLink {
  createLink(input: {expiresAt: "2026-02-02T21:33:18Z", assetID: 4}) {
    path
  }
}
```

#### List Tomes Example

List information about all available tomes.

```graphql
query listtomes{
    tomes {
      edges {
        node {
          id
          name
          tactic
          description
          paramDefs
        }
      }
    }
}
```

### List Tomes (Filter) Example

List information about all available tomes which are made for persistence.

```graphql
query listtomes{
    tomes(where:{tactic: PERSISTENCE}) {
      edges {
        node {
          id
          name
          tactic
          description
          paramDefs
        }
      }
    }
}
```

## CDN HTTP API

### Upload - POST /cdn/upload - AUTHENTICATED

The upload API for the Tavern CDN use forms and the POST method. The parameters are `fileName` and `fileContent`. and the API will return an Ent ID for the file created. A curl example is shown below:

```bash
[$ /tmp] curl --cookie "auth-session=REDACTED" -F "fileName=test_file" -F "fileContent=@/path/to/file" https://example.com/cdn/upload
{"data":{"file":{"id":4}}}%
```

### Create a link - AUTHENTICATED

Once a file's been uploaded you won't be able to download it until you create a link for it through the graphql playground `/playground`

```graphql
mutation tempLink {
  createLink(input: {expiresAt: "2026-02-02T21:33:18Z", downloadsRemaining: 10, path: "notmalware", assetID: 4}) {
    path
  }
}
```

This will create a link that allows the link to be active until Feburary 2nd 2026 at 21:33:18 UTC with 10 downloads. These two conditions are or'd so if either is allowed the download will work.

If no path is specified a random 6 character path will be generated. In the graphql query above we request the path back to ensure we know where to grab the file.

### Playground - GET /cdn/{path} - UNAUTHENTICATED

The download API is a simple GET request where the `fileName` provided as part of the upload request(or any `File` Ent) is appended to the path. Additionally the endpoint is unauthenticated so no cookie is required (and easy to use from Imix!). An example of accessing the API via eldritch is below:

```python
f = http.get(f"https://example.com/cdn/{fileName}", allow_insecure=True)
```

As these files are stored in the `File` Ent, they can also be accessed via the `asset` eldritch library functions.
