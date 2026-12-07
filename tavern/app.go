package main

import (
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/pprof"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"entgo.io/contrib/entgql"
	gqlgraphql "github.com/99designs/gqlgen/graphql"
	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/playground"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/urfave/cli"
	"golang.org/x/net/http2"
	"golang.org/x/net/http2/h2c"
	"google.golang.org/grpc"
	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/builder"
	"realm.pub/tavern/internal/builder/builderpb"
	"realm.pub/tavern/internal/builder/executor"
	"realm.pub/tavern/internal/c2"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/cdn"
	"realm.pub/tavern/internal/crypto"
	"realm.pub/tavern/internal/cryptocodec"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/buildprofile"
	"realm.pub/tavern/internal/ent/migrate"
	"realm.pub/tavern/internal/graphql"
	"realm.pub/tavern/internal/hostcheck"
	tavernhttp "realm.pub/tavern/internal/http"
	tavernshell "realm.pub/tavern/internal/http/shell"
	"realm.pub/tavern/internal/http/stream"
	"realm.pub/tavern/internal/logging"
	tavernmcp "realm.pub/tavern/internal/mcp"
	"realm.pub/tavern/internal/portals"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/internal/portals/pty"
	"realm.pub/tavern/internal/portals/ssh"
	"realm.pub/tavern/internal/redirectors"
	"realm.pub/tavern/internal/redirectors/managed"
	"realm.pub/tavern/internal/scheduler"
	"realm.pub/tavern/internal/secrets"
	"realm.pub/tavern/internal/www"
	"realm.pub/tavern/portals/portalpb"
	"realm.pub/tavern/tomes"
	"realm.pub/tavern/tools"

	_ "realm.pub/tavern/internal/redirectors/dns"
	_ "realm.pub/tavern/internal/redirectors/grpc"
	_ "realm.pub/tavern/internal/redirectors/http1"
	_ "realm.pub/tavern/internal/redirectors/icmp"
	_ "realm.pub/tavern/internal/redirectors/quic"
	_ "realm.pub/tavern/internal/scheduler/gcp"
	_ "realm.pub/tavern/internal/scheduler/mem"
)

func logFlags() []cli.Flag {
	return []cli.Flag{
		cli.StringFlag{
			Name:   "log",
			Usage:  "Log preset or subsystem filter (e.g. dev, prod, portals, portals=debug, prod,c2=debug)",
			Value:  DefaultLogSpec,
			EnvVar: EnvLogSpec.Key,
		},
		cli.StringFlag{
			Name:   "log-format",
			Usage:  "Log output format override (text, json)",
			EnvVar: EnvLogFormat.Key,
		},
	}
}

func applySubcommandLogFlags(c *cli.Context) error {
	var (
		cliSpec   string
		cliFormat string
		reconfig  bool
		envSpec   = os.Getenv(EnvLogSpec.Key)
		envFormat = os.Getenv(EnvLogFormat.Key)
	)
	if c.GlobalIsSet("log") {
		cliSpec = c.GlobalString("log")
	}
	if c.IsSet("log") && (!c.GlobalIsSet("log") || c.String("log") != envSpec) {
		cliSpec = c.String("log")
		reconfig = true
	}
	if c.GlobalIsSet("log-format") {
		cliFormat = c.GlobalString("log-format")
	}
	if c.IsSet("log-format") && (!c.GlobalIsSet("log-format") || c.String("log-format") != envFormat) {
		cliFormat = c.String("log-format")
		reconfig = true
	}
	if !reconfig {
		return nil
	}
	return configureLogging(cliSpec, cliFormat)
}

func newApp(ctx context.Context) (app *cli.App) {
	app = cli.NewApp()
	app.Name = "tavern"
	app.Description = "Teamserver implementation for Realm, see https://docs.realm.pub for more details"
	app.Usage = "Time for an Adventure!"
	app.Version = Version
	app.Flags = logFlags()
	app.Before = func(c *cli.Context) error {
		var cliSpec, cliFormat string
		if c.IsSet("log") {
			cliSpec = c.String("log")
		}
		if c.IsSet("log-format") {
			cliFormat = c.String("log-format")
		}
		return configureLogging(cliSpec, cliFormat)
	}
	app.Action = func(c *cli.Context) error {
		return runTavern(
			ctx,
			ConfigureHTTPServerFromEnv(),
			ConfigureMySQLFromEnv(),
			ConfigureOAuthFromEnv("/oauth/authorize"),
		)
	}
	app.Commands = []cli.Command{
		{
			Name:      "redirector",
			Usage:     "Run a redirector connecting agents using a specific transport to the server",
			ArgsUsage: "[upstream_address]",
			Flags: append([]cli.Flag{
				cli.StringFlag{
					Name:  "listen",
					Usage: "Address to listen on for incoming redirector traffic (default: :8080)",
					Value: ":8080",
				},
				cli.StringFlag{
					Name:  "transport",
					Usage: "Transport protocol to use for redirector",
					Value: "grpc",
				},
				cli.StringFlag{
					Name:  "tls-hostname",
					Usage: "Enable TLS and use this hostname for certificate provisioning via ACME (e.g. redirector.example.com); falls back to self-signed if ACME fails",
				},
			}, logFlags()...),
			Action: func(c *cli.Context) error {
				if err := applySubcommandLogFlags(c); err != nil {
					return err
				}
				var (
					upstream    = c.Args().First()
					listenOn    = c.String("listen")
					transport   = c.String("transport")
					tlsHostname = c.String("tls-hostname")
				)
				if upstream == "" {
					return fmt.Errorf("gRPC upstream address is required (first argument)")
				}
				if listenOn == "" {
					listenOn = ":8080"
				}
				if transport == "" {
					transport = "grpc"
				}
				var (
					managementURL string
					store         managed.Store
					identity      *managed.Identity
					gate          *redirectors.Gate
				)
				if c.Bool("managed") {
					var err error
					managementURL, err = managed.ManagementURL(c.String("management-url"), upstream)
					if err != nil {
						return err
					}
					cfg := managed.Config{Upstream: managementURL, Transport: transport, Domains: c.StringSlice("domain"), Token: strings.TrimSpace(os.Getenv("REALM_REDIRECTOR_ENROLLMENT_TOKEN")), IdentityFile: c.String("identity-file"), IdentitySecret: c.String("identity-secret")}
					if len(cfg.Domains) == 0 {
						return fmt.Errorf("managed redirector requires at least one --domain")
					}
					var closeStore func() error
					store, closeStore, err = managed.OpenStore(ctx, cfg)
					if err != nil {
						return err
					}
					defer closeStore()
					identity, err = managed.EnsureIdentity(ctx, cfg, store)
					if err != nil {
						return err
					}
					gate = redirectors.NewGate()
					gate.SetEnabled(false)
					if err := managed.WaitForInitialCheckin(ctx, managementURL, identity, gate); err != nil {
						return fmt.Errorf("initial redirector check-in: %w", err)
					}
					ctx = redirectors.WithGate(ctx, gate)
				}

				var tlsCfg *tls.Config
				if tlsHostname != "" {
					var err error
					tlsCfg, err = redirectors.NewTLSConfig(ctx, tlsHostname)
					if err != nil {
						return fmt.Errorf("failed to configure TLS: %w", err)
					}
					startupLog.InfoContext(ctx, "TLS configured for redirector", "hostname", tlsHostname)
				}

				if identity != nil {
					checkinCtx, cancelCheckins := context.WithCancel(ctx)
					defer cancelCheckins()
					go managed.RunCheckinsWithStoreAndGate(checkinCtx, managementURL, identity, store, gate)
				}

				startupLog.InfoContext(ctx, "starting redirector", "upstream", upstream, "transport", transport, "listen_on", listenOn, "tls_hostname", tlsHostname)
				return redirectors.Run(ctx, transport, listenOn, upstream, tlsCfg)
			},
			Subcommands: cli.Commands{
				cli.Command{
					Name:  "list",
					Usage: "List available redirectors",
					Action: func(c *cli.Context) error {
						redirectorNames := redirectors.List()
						if len(redirectorNames) == 0 {
							fmt.Println("No redirectors registered")
							return nil
						}
						fmt.Println("Available redirectors:")
						for _, name := range redirectorNames {
							fmt.Printf("- %s\n", name)
						}
						return nil
					},
				},
			},
		},
		{
			Name:  "builder",
			Usage: "Run a builder that compiles agents for target platforms",
			Flags: append([]cli.Flag{
				cli.StringFlag{
					Name:  "config",
					Usage: "Path to the builder YAML configuration file",
				},
				cli.StringFlag{
					Name:  "executor",
					Usage: "Executor to run builds with (docker, local)",
				},
			}, logFlags()...),
			Action: func(c *cli.Context) error {
				if err := applySubcommandLogFlags(c); err != nil {
					return err
				}
				configPath := c.String("config")
				var cliExec *string
				if c.IsSet("executor") {
					value := c.String("executor")
					cliExec = &value
				}
				cfg, err := loadBuilderConfig(configPath, cliExec)
				if err != nil {
					return err
				}

				startupLog.InfoContext(ctx, "starting builder",
					"config", configPath,
					"supported_targets", cfg.SupportedTargets,
					"executor", cfg.Executor,
				)

				var exec executor.Executor
				switch cfg.Executor {
				case "local":
					exec = executor.NewLocalExecutor()
				case "docker":
					dockerExec, err := executor.NewDockerExecutorFromEnv(ctx)
					if err != nil {
						return fmt.Errorf("failed to create docker executor: %w", err)
					}
					exec = dockerExec
				default:
					return fmt.Errorf("unsupported executor %q, must be one of: docker, local", cfg.Executor)
				}

				return builder.Run(ctx, cfg, exec)
			},
		},
	}
	return
}

func loadBuilderConfig(configPath string, cliExec *string) (*builder.Config, error) {
	if cliExec != nil && *cliExec != "docker" && *cliExec != "local" {
		return nil, fmt.Errorf("unsupported executor %q, must be one of: docker, local", *cliExec)
	}
	cfg := builder.DefaultConfig()
	if configPath != "" {
		var err error
		if cliExec == nil {
			cfg, err = builder.ParseConfig(configPath)
		} else {
			cfg, err = builder.ParseConfigWithExecutor(configPath, *cliExec)
		}
		if err != nil {
			return nil, fmt.Errorf("failed to parse builder config: %w", err)
		}
	}
	if configPath == "" && cliExec != nil {
		cfg.Executor = *cliExec
	}
	return cfg, nil
}

func runTavern(ctx context.Context, options ...func(*Config)) error {
	srv, err := NewServer(ctx, options...)
	if err != nil {
		return err
	}
	defer srv.Close()

	// Start Metrics Server (if configured)
	if srv.MetricsHTTP != nil {
		if srv.HTTP.Addr == srv.MetricsHTTP.Addr {
			return fmt.Errorf(
				"tavern and metrics http must have different listen configurations (tavern=%q, metrics=%q)",
				srv.HTTP.Addr,
				srv.MetricsHTTP.Addr,
			)
		}
		go func(ctx context.Context) {
			startupLog.InfoContext(ctx, "metrics http server started", "metrics_addr", srv.MetricsHTTP.Addr)
			if err := srv.MetricsHTTP.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				startupLog.WarnContext(ctx, "metrics http server stopped", "error", err)
			}
		}(ctx)
	}

	// Listen & Serve HTTP Traffic
	startupLog.InfoContext(ctx, "http server started", "http_addr", srv.HTTP.Addr)
	if err := srv.HTTP.ListenAndServe(); err != nil {
		if errors.Is(err, http.ErrServerClosed) {
			startupLog.InfoContext(ctx, "http server stopped")
		} else {
			startupLog.ErrorContext(ctx, "http server stopped", "error", err)
		}
		return fmt.Errorf("http server stopped: %w", err)
	}

	return nil
}

// Server responsible for handling Tavern requests.
type Server struct {
	HTTP        *http.Server
	MetricsHTTP *http.Server
	client      *ent.Client
	closeOnce   sync.Once
	closeErr    error
}

// Close should always be called to clean up a Tavern server.
func (srv *Server) Close() error {
	srv.closeOnce.Do(func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()

		if srv.HTTP != nil {
			_ = srv.HTTP.Shutdown(shutdownCtx)
		}
		if srv.MetricsHTTP != nil {
			_ = srv.MetricsHTTP.Shutdown(shutdownCtx)
		}
		if srv.client != nil {
			srv.closeErr = srv.client.Close()
		}
	})
	return srv.closeErr
}

// NewServer initializes a Tavern HTTP server with the provided configuration.
func NewServer(ctx context.Context, options ...func(*Config)) (*Server, error) {
	if err := validateResourcePrefix(EnvResourcePrefix.String()); err != nil {
		return nil, err
	}
	tokens, err := parseBuilderEnrollmentTokens(EnvBuilderEnrollmentTokens.String())
	if err != nil {
		return nil, err
	}
	redirectorTokens, err := parseRedirectorEnrollmentTokens(EnvRedirectorEnrollmentTokens.String())
	if err != nil {
		return nil, err
	}
	// Get server key pair from secrets manager (for OAuth)
	pubKey, privKey, err := getKeyPairEd25519()
	if err != nil {
		log.Fatalf("[FATAL] failed to get ed25519 key pair: %v", err)
	}
	// Initialize Config
	cfg := &Config{}
	for _, opt := range options {
		opt(cfg)
	}

	// Create Ent Client
	client, err := cfg.Connect()
	if err != nil {
		return nil, fmt.Errorf("failed to open graph: %w", err)
	}

	// Initialize Graph Schema
	if err := client.Schema.Create(
		ctx,
		migrate.WithGlobalUniqueID(true),
	); err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to initialize graph schema: %w", err)
	}
	if err := seedBuilderEnrollmentTokens(ctx, client, tokens); err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to seed builder enrollment tokens: %w", err)
	}
	if err := seedRedirectorEnrollmentTokens(ctx, client, redirectorTokens); err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to seed redirector enrollment tokens: %w", err)
	}

	// Load Default Tomes
	// Load Tools
	if err := tools.UploadTools(ctx, client, tools.FileSystem); err != nil {
		startupLog.ErrorContext(ctx, "failed to upload tools", "error", err)
	}

	if cfg.IsDefaultTomeImportEnabled() {
		if err := tomes.UploadTomes(ctx, client, tomes.FileSystem); err != nil {
			startupLog.ErrorContext(ctx, "failed to upload default tomes", "error", err)
		}
	}

	// Ensure Default Build Profile
	if err := ensureDefaultBuildProfile(ctx, client); err != nil {
		startupLog.ErrorContext(ctx, "failed to ensure default build profile", "error", err)
	}

	// Initialize Git Tome Importer
	git := cfg.NewGitImporter(client)

	// Initialize Builder CA
	builderCACert, builderCAKey, err := getBuilderCA()
	if err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to initialize builder CA: %w", err)
	}

	// Get server X25519 public key for agent builds
	serverX25519PubKey, err := GetPubKey()
	if err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to get server X25519 public key: %w", err)
	}
	serverPubkeyB64 := base64.StdEncoding.EncodeToString(serverX25519PubKey.Bytes())

	// Initialize Test Data
	if cfg.IsTestDataEnabled() {
		createTestData(ctx, client)
	}

	// Configure Authentication
	var withAuthentication tavernhttp.Option
	if cfg.oauth.ClientID != "" || cfg.oauthProxyEnabled() {
		withAuthentication = tavernhttp.WithAuthentication(client)
	} else {
		withAuthentication = tavernhttp.WithAuthenticationBypass(client)
	}

	// Configure Shell Muxes
	wsShellMux, grpcShellMux := cfg.NewShellMuxes(ctx)
	go func() {
		if err := wsShellMux.Start(ctx); err != nil {
			startupLog.ErrorContext(ctx, "websocket shell mux stopped", "error", err)
		}
	}()
	go func() {
		if err := grpcShellMux.Start(ctx); err != nil {
			startupLog.ErrorContext(ctx, "grpc shell mux stopped", "error", err)
		}
	}()

	// Configure Portal Mux
	portalMux := cfg.NewPortalMux(ctx)

	// Initialize Scheduler
	schedulerURI := EnvSchedulerURI.String()
	startupLog.InfoContext(ctx, "initializing scheduler", "uri", schedulerURI)
	sched, err := scheduler.New(ctx, schedulerURI)
	if err != nil {
		client.Close()
		return nil, fmt.Errorf("failed to initialize scheduler (uri=%q): %w", schedulerURI, err)
	}
	startupLog.InfoContext(ctx, "scheduler initialized successfully", "uri", schedulerURI)

	// Determine host check URL based on the scheduler backend.
	// The in-memory scheduler fires HTTP requests from the same process,
	// so localhost is always reachable. For external schedulers like GCP
	// Cloud Scheduler, requests originate outside this process and must
	// target a publicly accessible address (OAUTH_DOMAIN).
	listenAddr := "0.0.0.0:80"
	if cfg.srv != nil && cfg.srv.Addr != "" {
		listenAddr = cfg.srv.Addr
	}
	var hostCheckURL string

	// The in-memory scheduler uses robfig/cron which supports "@every 10s"
	// for sub-minute intervals. External schedulers like GCP Cloud Scheduler
	// only support standard unix-cron expressions with a minimum granularity
	// of 1 minute, so we use "* * * * *" (every minute) instead.
	var hostCheckSchedule string

	schedulerURL, _ := url.Parse(schedulerURI)
	if schedulerURL != nil && schedulerURL.Scheme == "mem" {
		hostCheckURL = fmt.Sprintf("http://127.0.0.1%s/internal/host-check", portFromAddr(listenAddr))
		hostCheckSchedule = "@every 10s"
	} else {
		domain := EnvOAuthDomain.String()
		if domain == "" {
			client.Close()
			sched.Close()
			return nil, fmt.Errorf("OAUTH_DOMAIN must be set when using an external scheduler (SCHEDULER_URI=%q)", schedulerURI)
		}
		if !strings.HasPrefix(domain, "http") {
			domain = fmt.Sprintf("https://%s", domain)
		}
		hostCheckURL = fmt.Sprintf("%s/internal/host-check", strings.TrimRight(domain, "/"))
		hostCheckSchedule = "* * * * *"
	}
	// Generate a JWT scoped to the host-check endpoint.
	hostCheckToken, err := hostcheck.NewToken(privKey)
	if err != nil {
		client.Close()
		sched.Close()
		return nil, fmt.Errorf("failed to generate host-check JWT: %w", err)
	}
	startupLog.InfoContext(ctx, "resolved host check configuration", "schedule", hostCheckSchedule, "scheduler_scheme", schedulerURL.Scheme)

	// Schedule a recurring host-lost check.
	// In-memory: fires every 10 seconds via robfig/cron.
	// GCP Cloud Scheduler: fires every minute (minimum supported granularity).
	// If the job is already scheduled (e.g. from a previous startup), the
	// scheduler will return an error which we log and ignore.
	hostLostJobName := fmt.Sprintf("%s-host-lost-poll", EnvResourcePrefix.String())
	startupLog.InfoContext(ctx, "scheduling host-lost-poll job", "job_name", hostLostJobName, "schedule", hostCheckSchedule)
	if err := sched.Schedule(ctx, scheduler.Job{
		Name:     hostLostJobName,
		Schedule: hostCheckSchedule,
		HTTPTarget: scheduler.HTTPTarget{
			URL:     hostCheckURL,
			Method:  "POST",
			Headers: map[string]string{"Authorization": "Bearer " + hostCheckToken},
		},
	}); err != nil {
		if errors.Is(err, scheduler.ErrJobExists) {
			startupLog.InfoContext(ctx, "host-lost-poll job already scheduled, skipping", "job_name", hostLostJobName)
		} else {
			client.Close()
			sched.Close()
			return nil, fmt.Errorf("failed to schedule host-lost check (schedule=%q): %w", hostCheckSchedule, err)
		}
	} else {
		startupLog.InfoContext(ctx, "host-lost-poll job scheduled successfully", "job_name", hostLostJobName, "schedule", hostCheckSchedule)
	}

	// GraphQL Handler (shared with MCP)
	gqlHandler := newGraphQLHandler(client, git, graphql.WithBuilderCAKey(builderCAKey), graphql.WithBuilderCA(builderCACert), graphql.WithPortalMux(portalMux))

	// Login via the oauth proxy when configured, otherwise directly against the identity provider
	oauthLoginHandler := auth.NewOAuthLoginHandler(cfg.oauth, privKey)
	if cfg.oauthProxyEnabled() {
		oauthLoginHandler = auth.NewProxyLoginHandler(cfg.oauthProxyURL, cfg.oauthProxyReturnTo)
	}

	// Route Map
	routes := tavernhttp.RouteMap{
		"/status": tavernhttp.Endpoint{
			Handler:              newStatusHandler(),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/rda/code": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewRDACodeHandler(client),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/rda/token": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewRDATokenHandler(client),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/rda/approve": tavernhttp.Endpoint{
			Handler: tavernhttp.NewRDAApproveHandler(client),
		},
		"/auth/rda/revoke": tavernhttp.Endpoint{
			Handler: tavernhttp.NewRDARevokeHandler(client),
		},
		"/api/auth/signout": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewSignoutHandler(),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/access_token/redirect": tavernhttp.Endpoint{
			Handler:          auth.NewTokenRedirectHandler(),
			LoginRedirectURI: "/oauth/login",
		},
		"/oauth/login": tavernhttp.Endpoint{
			Handler:              oauthLoginHandler,
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/graphql": tavernhttp.Endpoint{Handler: gqlHandler, AllowUnactivated: true},
		"/auth/builder/enroll": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewBuilderEnrollHandler(client, builderCACert, builderCAKey),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/redirector/enroll": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewRedirectorEnrollHandler(client, builderCACert, builderCAKey),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/redirector/checkin": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewRedirectorCheckinHandler(client, builderCACert),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/auth/redirector/renew": tavernhttp.Endpoint{
			Handler:              tavernhttp.NewRedirectorRenewHandler(client, builderCACert, builderCAKey),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/c2.C2/": tavernhttp.Endpoint{
			Handler:              newGRPCHandler(client, grpcShellMux, portalMux),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/portal.Portal/": tavernhttp.Endpoint{
			Handler: newPortalGRPCHandler(client, portalMux),
		},
		"/builder.Builder/": tavernhttp.Endpoint{
			Handler:              newBuilderGRPCHandler(client, builderCACert, serverPubkeyB64),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/cdn/": tavernhttp.Endpoint{
			Handler:              cdn.NewLinkDownloadHandler(client, "/cdn/"),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/cdn/hostfiles/": tavernhttp.Endpoint{
			Handler: cdn.NewHostFileDownloadHandler(client, "/cdn/hostfiles/"),
		},
		"/cdn/screenshots/": tavernhttp.Endpoint{
			Handler: cdn.NewScreenshotDownloadHandler(client, "/cdn/screenshots/"),
		},
		"/cdn/screenshots/all/": tavernhttp.Endpoint{
			Handler: cdn.NewHostScreenshotsDownloadHandler(client, "/cdn/screenshots/all/"),
		},
		"/cdn/screenshots/thumbnail/": tavernhttp.Endpoint{
			Handler: cdn.NewScreenshotThumbnailDownloadHandler(client, "/cdn/screenshots/thumbnail/"),
		},
		"/assets/download/": tavernhttp.Endpoint{
			Handler: cdn.NewDownloadHandler(client, "/assets/download/"),
		},
		"/cdn/upload": tavernhttp.Endpoint{
			Handler: cdn.NewUploadHandler(client),
		},
		"/shell/ws": tavernhttp.Endpoint{
			Handler: tavernshell.NewHandler(client, portalMux),
		},
		"/shellv2/ws": tavernhttp.Endpoint{
			Handler: tavernshell.NewHandler(client, portalMux),
		},
		"/shell/ping": tavernhttp.Endpoint{
			Handler: stream.NewPingHandler(client, wsShellMux),
		},
		"/portals/ssh/ws": tavernhttp.Endpoint{
			Handler: ssh.NewHandler(client, portalMux),
		},
		"/portals/pty/ws": tavernhttp.Endpoint{
			Handler: pty.NewHandler(client, portalMux),
		},
		"/internal/host-check": tavernhttp.Endpoint{
			Handler:              hostcheck.NewHandler(client, pubKey),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		},
		"/": tavernhttp.Endpoint{
			Handler:          www.NewHandler(),
			LoginRedirectURI: "/oauth/login",
			AllowUnactivated: true,
		},
		"/playground": tavernhttp.Endpoint{
			Handler:          playground.Handler("Realm - Red Team Engagement Platform", "/graphql"),
			LoginRedirectURI: "/oauth/login",
		},
	}

	// Register the OAuth callback matching the configured mode: /oauth/complete verifies signed
	// assertions from oauthproxy in proxy mode, whereas /oauth/authorize handles direct IDP
	// callbacks otherwise.
	if cfg.oauthProxyEnabled() {
		routes["/oauth/complete"] = tavernhttp.Endpoint{
			Handler:              auth.NewProxyAssertionHandler(cfg.oauthProxyKeySource, client, cfg.oauthProxyReturnTo),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		}
	} else {
		routes["/oauth/authorize"] = tavernhttp.Endpoint{
			Handler: auth.NewOAuthAuthorizationHandler(
				cfg.oauth,
				pubKey,
				client,
				cfg.userProfiles,
			),
			AllowUnauthenticated: true,
			AllowUnactivated:     true,
		}
	}

	// Setup Profiling
	if cfg.IsPProfEnabled() {
		startupLog.WarnContext(ctx, "performance profiling is enabled, do not use in production as this may leak sensitive information")
		registerProfiler(routes)
	}

	// Setup MCP Server
	if cfg.IsMCPEnabled() {
		startupLog.InfoContext(ctx, "AI MCP server is enabled at /mcp")
		mcpHandler := tavernmcp.NewHandler(client, Version, gqlHandler)
		routes["/mcp/"] = tavernhttp.Endpoint{
			Handler: mcpHandler,
		}
	}

	// Create Tavern HTTP Server
	srv := tavernhttp.NewServer(
		routes,
		withAuthentication,
	)

	// Configure HTTP/2 (support for without TLS)
	handler := h2c.NewHandler(srv, &http2.Server{})

	// Initialize HTTP Server
	if cfg.srv == nil {
		cfg.srv = &http.Server{
			Addr:    "0.0.0.0:80",
			Handler: handler,
		}
	} else {
		cfg.srv.Handler = handler
	}

	// Enable HTTP/2
	if err := http2.ConfigureServer(cfg.srv, &http2.Server{}); err != nil {
		client.Close()
		sched.Close()
		return nil, fmt.Errorf("failed to configure http/2: %w", err)
	}

	// Initialize Server
	tSrv := &Server{
		HTTP:   cfg.srv,
		client: client,
	}

	// Setup Metrics
	if cfg.IsMetricsEnabled() {
		startupLog.WarnContext(ctx, "metrics reporting is enabled, unauthenticated /metrics endpoint will be available", "metrics_addr", EnvHTTPMetricsListenAddr.String())
		tSrv.MetricsHTTP = newMetricsServer()
	}

	// Shutdown for Test Run & Exit
	if cfg.IsTestRunAndExitEnabled() {
		go func() {
			tSrv.Close()
		}()
	}

	return tSrv, nil
}

func newGraphQLHandler(client *ent.Client, repoImporter graphql.RepoImporter, options ...func(*graphql.Resolver)) http.Handler {
	srv := handler.NewDefaultServer(graphql.NewSchema(client, repoImporter, options...))
	srv.Use(entgql.Transactioner{TxOpener: client})

	// Post-execution GraphQL operation logging
	srv.AroundOperations(func(ctx context.Context, next gqlgraphql.OperationHandler) gqlgraphql.ResponseHandler {
		if logging.EntrypointFromContext(ctx) != "mcp" {
			ctx = logging.WithEntrypoint(ctx, "graphql")
		}
		start := time.Now()
		respHandler := next(ctx)
		if respHandler == nil {
			return nil
		}

		return func(rctx context.Context) *gqlgraphql.Response {
			resp := respHandler(rctx)
			if resp == nil {
				return nil
			}

			logCtx := rctx
			if logging.EntrypointFromContext(logCtx) != "mcp" {
				logCtx = logging.WithEntrypoint(logCtx, "graphql")
			}

			oc := gqlgraphql.GetOperationContext(rctx)
			if oc == nil {
				oc = gqlgraphql.GetOperationContext(ctx)
			}

			var (
				opName string
				opType = "query"
				vars   map[string]any
				rawQ   string
			)
			if oc != nil {
				opName = oc.OperationName
				if oc.Operation != nil {
					if opName == "" {
						opName = oc.Operation.Name
					}
					if oc.Operation.Operation != "" {
						opType = string(oc.Operation.Operation)
					}
				}
				vars = logging.ScrubMap(oc.Variables)
				rawQ = oc.RawQuery
			}

			attrs := []any{
				"operation", opName,
				"operation_type", opType,
				"variables", vars,
				"duration_ms", time.Since(start).Milliseconds(),
				"error_count", len(resp.Errors),
			}
			if logging.LogGraphQLRawQueryEnabled() {
				attrs = append(attrs, "raw_query", rawQ)
			}

			targetLog := gqlQueryLog
			if opType == "mutation" {
				targetLog = gqlMutationLog
			}
			if len(resp.Errors) > 0 {
				targetLog.WarnContext(logCtx, "graphql operation completed with errors", attrs...)
			} else {
				targetLog.InfoContext(logCtx, "graphql operation completed", attrs...)
			}

			return resp
		}
	})

	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "*")
		srv.ServeHTTP(w, req)
	})
}

func newSecretsManager() (secrets.SecretsManager, error) {
	if EnvGCPProjectID.String() == "" && EnvSecretsManagerPath.String() == "" {
		defaultPath := fmt.Sprintf("/tmp/%s-secrets", EnvResourcePrefix.String())
		startupLog.Warn("no configuration provided for secret manager path, using a potentially insecure default", "path", defaultPath)
		return secrets.NewDebugFileSecrets(defaultPath)
	}
	if EnvSecretsManagerPath.String() == "" {
		return secrets.NewGcp(EnvGCPProjectID.String(), EnvResourcePrefix.String())
	}

	return secrets.NewDebugFileSecrets(EnvSecretsManagerPath.String())
}

func GetPubKey() (*ecdh.PublicKey, error) {
	pub, _, err := getKeyPairX25519()
	return pub, err
}

// getKeyPairX25519 returns the server's X25519 key pair (derived from ED25519)
func getKeyPairX25519() (pubKey *ecdh.PublicKey, privKey *ecdh.PrivateKey, err error) {
	secretsManager, err := newSecretsManager()
	if err != nil {
		return nil, nil, err
	}

	pubKey, err = crypto.GetPubKeyX25519(secretsManager)
	if err != nil {
		return nil, nil, err
	}

	privKey, err = crypto.GetPrivKeyX25519(secretsManager)
	if err != nil {
		return nil, nil, err
	}

	return pubKey, privKey, nil
}

// getKeyPairEd25519 returns the server's ED25519 key pair
func getKeyPairEd25519() (pubKey []byte, privKey []byte, err error) {
	secretsManager, err := newSecretsManager()
	if err != nil {
		return nil, nil, err
	}

	pubKey, err = crypto.GetPubKeyED25519(secretsManager)
	if err != nil {
		return nil, nil, err
	}

	privKey, err = crypto.GetPrivKeyED25519(secretsManager)
	if err != nil {
		return nil, nil, err
	}

	return pubKey, privKey, nil
}

// getBuilderCA returns the Builder CA certificate and private key for signing builder certificates.
// It uses the existing ED25519 key from the secrets manager.
func getBuilderCA() (caCert *x509.Certificate, caKey ed25519.PrivateKey, err error) {
	secretsManager, err := newSecretsManager()
	if err != nil {
		return nil, nil, err
	}

	caKey, err = crypto.GetPrivKeyED25519(secretsManager)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to get ED25519 private key: %w", err)
	}

	caCert, err = builder.CreateCA(caKey)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to create builder CA: %w", err)
	}

	return caCert, caKey, nil
}

func newPortalGRPCHandler(graph *ent.Client, portalMux *mux.Mux) http.Handler {
	portalSrv := portals.New(graph, portalMux)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			grpcWithUnaryLogging,
			grpcWithUnaryMetrics,
		),
		grpc.ChainStreamInterceptor(
			grpcWithStreamLogging,
			grpcWithStreamMetrics,
		),
	)
	portalpb.RegisterPortalServer(grpcSrv, portalSrv)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			http.Error(w, "grpc requires HTTP/2", http.StatusBadRequest)
			return
		}

		if contentType := r.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "application/grpc") {
			http.Error(w, "must specify Content-Type application/grpc", http.StatusBadRequest)
			return
		}

		grpcSrv.ServeHTTP(w, r)
	})
}

func newBuilderGRPCHandler(client *ent.Client, caCert *x509.Certificate, serverPubkey string) http.Handler {
	builderSrv := builder.New(client, serverPubkey)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			grpcWithUnaryLogging,
			builder.NewMTLSAuthInterceptor(caCert, client),
			grpcWithUnaryMetrics,
		),
		grpc.ChainStreamInterceptor(
			grpcWithStreamLogging,
			builder.NewMTLSStreamAuthInterceptor(caCert, client),
			grpcWithStreamMetrics,
		),
	)
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			http.Error(w, "grpc requires HTTP/2", http.StatusBadRequest)
			return
		}

		if contentType := r.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "application/grpc") {
			http.Error(w, "must specify Content-Type application/grpc", http.StatusBadRequest)
			return
		}

		grpcSrv.ServeHTTP(w, r)
	})
}

func newGRPCHandler(client *ent.Client, grpcShellMux *stream.Mux, portalMux *mux.Mux, c2Opts ...c2.Option) http.Handler {
	pub, priv, err := getKeyPairX25519()
	if err != nil {
		panic(err)
	}
	startupLog.Info("c2 server public key initialized", "server_pubkey", base64.StdEncoding.EncodeToString(pub.Bytes()))

	// Get ED25519 private key for JWT signing
	ed25519PubKey, ed25519PrivKey, err := getKeyPairEd25519()
	if err != nil {
		panic(err)
	}

	c2srv := c2.New(client, grpcShellMux, portalMux, ed25519PubKey, ed25519PrivKey, c2Opts...)
	xchacha := cryptocodec.StreamDecryptCodec{
		Csvc: cryptocodec.NewCryptoSvc(priv),
	}
	grpcSrv := grpc.NewServer(
		grpc.ForceServerCodecV2(xchacha),
		grpc.ChainUnaryInterceptor(
			grpcWithUnaryLogging,
			grpcWithUnaryMetrics,
		),
		grpc.ChainStreamInterceptor(
			grpcWithStreamLogging,
			grpcWithStreamMetrics,
		),
	)
	c2pb.RegisterC2Server(grpcSrv, c2srv)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			http.Error(w, "grpc requires HTTP/2", http.StatusBadRequest)
			return
		}

		if contentType := r.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "application/grpc") {
			http.Error(w, "must specify Content-Type application/grpc", http.StatusBadRequest)
			return
		}

		grpcSrv.ServeHTTP(w, r)
	})
}

func newMetricsServer() *http.Server {
	router := http.NewServeMux()
	router.Handle("/metrics", promhttp.Handler())
	return &http.Server{
		Addr:    EnvHTTPMetricsListenAddr.String(),
		Handler: router,
	}
}

func registerProfiler(router tavernhttp.RouteMap) {
	router.HandleFunc("/debug/pprof/", pprof.Index)
	router.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	router.HandleFunc("/debug/pprof/profile", pprof.Profile)
	router.HandleFunc("/debug/pprof/symbol", pprof.Symbol)

	// Manually add support for paths linked to by index page at /debug/pprof/
	router.Handle("/debug/pprof/goroutine", pprof.Handler("goroutine"))
	router.Handle("/debug/pprof/heap", pprof.Handler("heap"))
	router.Handle("/debug/pprof/threadcreate", pprof.Handler("threadcreate"))
	router.Handle("/debug/pprof/block", pprof.Handler("block"))
}

// portFromAddr extracts the port (including the colon prefix) from a listen
// address like "0.0.0.0:80" or ":8080". If the address contains no colon,
// the default ":80" is returned.
func portFromAddr(addr string) string {
	if i := strings.LastIndex(addr, ":"); i >= 0 {
		return addr[i:]
	}
	return ":80"
}

// defaultBuildProfileCallbackURI determines the callback URI for the
// default build profile's gRPC transport -- the configured OAuth domain if
// set (mirroring how the OAuth redirect URL is derived in config.go),
// falling back to localhost for deployments that haven't configured OAuth.
func defaultBuildProfileCallbackURI() string {
	domain := EnvOAuthDomain.String()
	if domain == "" {
		return "http://127.0.0.1:8000"
	}
	if !strings.HasPrefix(domain, "http") {
		domain = fmt.Sprintf("https://%s", domain)
	}
	return domain
}

const legacyDefaultBuildProfileDescription = "Default build profile. Callback points at the configured OAuth domain, or localhost if OAuth is not configured."

// ensureDefaultBuildProfile creates a "Default" build profile the first time
// Tavern starts up, clears the old generated description where it remains, and
// migrates the legacy git-clone setup script to the embedded-source default.
func ensureDefaultBuildProfile(ctx context.Context, client *ent.Client) error {
	exists, err := client.BuildProfile.Query().
		Where(buildprofile.Name(builder.DefaultBuildProfileName)).
		Exist(ctx)
	if err != nil {
		return fmt.Errorf("failed to check for existing default build profile: %w", err)
	}
	if exists {
		if err := client.BuildProfile.Update().
			Where(buildprofile.Name(builder.DefaultBuildProfileName), buildprofile.Description(legacyDefaultBuildProfileDescription)).
			SetDescription("").Exec(ctx); err != nil {
			return fmt.Errorf("failed to clear legacy default build profile description: %w", err)
		}
		if err := client.BuildProfile.Update().
			Where(buildprofile.Name(builder.DefaultBuildProfileName), buildprofile.Setupscript(builder.LegacyDefaultSetupScript)).
			SetSetupscript(builder.DefaultSetupScript).Exec(ctx); err != nil {
			return fmt.Errorf("failed to migrate legacy default build profile setup script: %w", err)
		}
		return nil
	}

	if _, err := client.BuildProfile.Create().
		SetName(builder.DefaultBuildProfileName).
		SetDescription("").
		SetTransports([]builderpb.BuildProfileTransport{
			{
				URI:      defaultBuildProfileCallbackURI(),
				Interval: 5,
				Type:     c2pb.Transport_TRANSPORT_GRPC,
			},
		}).
		Save(ctx); err != nil {
		return fmt.Errorf("failed to create default build profile: %w", err)
	}
	return nil
}
