package graphql_test

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/99designs/gqlgen/client"
	"github.com/99designs/gqlgen/graphql/handler"
	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage/mem"
	"realm.pub/tavern/internal/graphql"
	tavernhttp "realm.pub/tavern/internal/http"
	"realm.pub/tavern/tomes"
)

func TestCreateBuildTask(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	store := mem.New()
	git := tomes.NewGitImporter(graph, store)
	srv := tavernhttp.NewServer(
		tavernhttp.RouteMap{
			"/graphql": handler.NewDefaultServer(graphql.NewSchema(graph, git, graphql.WithFileStorage(store))),
		},
		tavernhttp.WithAuthenticationBypass(graph),
	)
	gqlClient := client.New(srv, client.Path("/graphql"))

	// Create a default build profile for use across tests
	defaultProfile := graph.BuildProfile.Create().
		SetName("test-profile").
		SetDescription("Test build profile").
		SaveX(ctx)
	defaultProfileID := strconv.Itoa(defaultProfile.ID)

	mutFull := `mutation createBuildTask($input: CreateBuildTaskInput!) {
		createBuildTask(input: $input) {
			id
			targetOs
			targetFormat
			buildScript
			artifactPath
			builder { id }
			profile {
				buildImage
				transports { uri interval type extra }
			}
		}
	}`
	mutIDOnly := `mutation createBuildTask($input: CreateBuildTaskInput!) {
		createBuildTask(input: $input) {
			id
		}
	}`

	t.Run("NoBuilders", func(t *testing.T) {
		var resp struct {
			CreateBuildTask struct {
				ID string
			}
		}
		err := gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
			"targetOS":  "PLATFORM_LINUX",
			"profileID": defaultProfileID,
		}))
		require.Error(t, err)
		assert.Contains(t, err.Error(), "no builder available")
	})

	t.Run("NoMatchingBuilder", func(t *testing.T) {
		// Create a builder that only supports Windows
		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_WINDOWS}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID string
			}
		}
		err := gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
			"targetOS":  "PLATFORM_LINUX",
			"profileID": defaultProfileID,
		}))
		require.Error(t, err)
		assert.Contains(t, err.Error(), "no builder available")
	})

	t.Run("BuilderPollingIntervalControlsFreshness", func(t *testing.T) {
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)
		worker := graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetPollInterval(30).
			SetLastSeenAt(time.Now().Add(-60 * time.Second)).
			SaveX(ctx)
		var resp struct{ CreateBuildTask struct{ ID string } }
		err := gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
			"targetOS": "PLATFORM_LINUX", "profileID": defaultProfileID,
		}))
		require.NoError(t, err)
		require.NotEmpty(t, resp.CreateBuildTask.ID)
		graph.Builder.UpdateOne(worker).SetPollInterval(5).SaveX(ctx)
		err = gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
			"targetOS": "PLATFORM_LINUX", "profileID": defaultProfileID,
		}))
		require.ErrorContains(t, err, "no builder available")
	})

	t.Run("SingleMatchingBuilder", func(t *testing.T) {
		// Clean up previous builders
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		linuxBuilder := graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID           string
				TargetOs     string
				TargetFormat string
				BuildScript  string
				ArtifactPath string
				Builder      struct {
					ID string
				}
				Profile struct {
					BuildImage string
					Transports []struct {
						URI      string
						Interval int
						Type     string
						Extra    *string
					}
				}
			}
		}
		err := gqlClient.Post(mutFull, &resp, client.Var("input", map[string]any{
			"targetOS":  "PLATFORM_LINUX",
			"profileID": defaultProfileID,
		}))
		require.NoError(t, err)
		require.NotEmpty(t, resp.CreateBuildTask.ID)
		assert.Equal(t, "PLATFORM_LINUX", resp.CreateBuildTask.TargetOs)
		assert.Equal(t, "TARGET_FORMAT_BIN", resp.CreateBuildTask.TargetFormat)
		assert.Equal(t, "spellshift/devcontainer:main", resp.CreateBuildTask.Profile.BuildImage)
		assert.Contains(t, resp.CreateBuildTask.BuildScript, "cargo build")
		require.Len(t, resp.CreateBuildTask.Profile.Transports, 1)
		assert.Equal(t, "http://127.0.0.1:8000", resp.CreateBuildTask.Profile.Transports[0].URI)
		assert.Equal(t, 5, resp.CreateBuildTask.Profile.Transports[0].Interval)
		assert.Equal(t, "TRANSPORT_GRPC", resp.CreateBuildTask.Profile.Transports[0].Type)
		assert.Contains(t, resp.CreateBuildTask.ArtifactPath, "x86_64-unknown-linux-musl")

		// Verify the builder edge
		bt := graph.BuildTask.GetX(ctx, convertID(resp.CreateBuildTask.ID))
		artifact := bt.QueryArtifact().OnlyX(ctx)
		assert.Equal(t, "IN_PROGRESS", string(artifact.Status))
		assert.Zero(t, artifact.Size)
		assert.Empty(t, artifact.Hash)
		assert.NotEmpty(t, artifact.StorageKey)
		assert.Contains(t, artifact.Name, "build/linux/bin/imix-")
		assignedBuilder := bt.QueryBuilder().OnlyX(ctx)
		assert.Equal(t, linuxBuilder.ID, assignedBuilder.ID)
	})

	t.Run("DefaultsApplied", func(t *testing.T) {
		// Clean up
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID           string
				TargetFormat string
				ArtifactPath string
				Profile      struct {
					BuildImage string
					Transports []struct {
						URI      string
						Interval int
						Type     string
					}
				}
			}
		}
		// Only specify targetOS and profileID; all other fields should get defaults.
		err := gqlClient.Post(`mutation createBuildTask($input: CreateBuildTaskInput!) {
			createBuildTask(input: $input) {
				id
				targetFormat
				artifactPath
				profile {
					buildImage
					transports { uri interval type }
				}
			}
		}`, &resp, client.Var("input", map[string]any{
			"targetOS":  "PLATFORM_LINUX",
			"profileID": defaultProfileID,
		}))
		require.NoError(t, err)
		assert.Equal(t, "TARGET_FORMAT_BIN", resp.CreateBuildTask.TargetFormat)
		assert.Equal(t, "spellshift/devcontainer:main", resp.CreateBuildTask.Profile.BuildImage)
		require.Len(t, resp.CreateBuildTask.Profile.Transports, 1)
		assert.Equal(t, "http://127.0.0.1:8000", resp.CreateBuildTask.Profile.Transports[0].URI)
		assert.Equal(t, 5, resp.CreateBuildTask.Profile.Transports[0].Interval)
		assert.Equal(t, "TRANSPORT_GRPC", resp.CreateBuildTask.Profile.Transports[0].Type)
		assert.Contains(t, resp.CreateBuildTask.ArtifactPath, "x86_64-unknown-linux-musl")
	})

	t.Run("CustomArtifactPath", func(t *testing.T) {
		// Clean up
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID           string
				ArtifactPath string
			}
		}
		err := gqlClient.Post(`mutation createBuildTask($input: CreateBuildTaskInput!) {
			createBuildTask(input: $input) {
				id
				artifactPath
			}
		}`, &resp, client.Var("input", map[string]any{
			"targetOS":     "PLATFORM_LINUX",
			"profileID":    defaultProfileID,
			"artifactPath": "/custom/path/to/binary",
		}))
		require.NoError(t, err)
		assert.Equal(t, "/custom/path/to/binary", resp.CreateBuildTask.ArtifactPath)
	})

	t.Run("EmptyArtifactPath", func(t *testing.T) {
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID           string
				ArtifactPath string
			}
		}
		err := gqlClient.Post(`mutation createBuildTask($input: CreateBuildTaskInput!) {
			createBuildTask(input: $input) { id artifactPath }
		}`, &resp, client.Var("input", map[string]any{
			"targetOS":     "PLATFORM_LINUX",
			"profileID":    defaultProfileID,
			"artifactPath": "",
		}))
		require.NoError(t, err)
		assert.Empty(t, resp.CreateBuildTask.ArtifactPath)
		bt := graph.BuildTask.GetX(ctx, convertID(resp.CreateBuildTask.ID))
		hasArtifact, err := bt.QueryArtifact().Exist(ctx)
		require.NoError(t, err)
		assert.False(t, hasArtifact, "artifactless build must not leave a pending asset")
	})

	t.Run("MultipleMatchingBuilders", func(t *testing.T) {
		// Clean up
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		// Create 3 builders that all support Linux
		builders := make(map[int]bool)
		for i := 0; i < 3; i++ {
			b := graph.Builder.Create().
				SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
				SetUpstream("https://example.com").
				SetLastSeenAt(time.Now()).
				SaveX(ctx)
			builders[b.ID] = true
		}

		// Create 20 build tasks and track which builders get selected
		selectedBuilders := make(map[int]bool)
		for i := 0; i < 20; i++ {
			var resp struct {
				CreateBuildTask struct {
					ID string
				}
			}
			err := gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
				"targetOS":  "PLATFORM_LINUX",
				"profileID": defaultProfileID,
			}))
			require.NoError(t, err)

			bt := graph.BuildTask.GetX(ctx, convertID(resp.CreateBuildTask.ID))
			assignedBuilder := bt.QueryBuilder().OnlyX(ctx)
			assert.True(t, builders[assignedBuilder.ID], "selected builder should be one of the candidates")
			selectedBuilders[assignedBuilder.ID] = true
		}

		// With 3 builders and 20 attempts, we should see at least 2 different builders selected
		assert.Greater(t, len(selectedBuilders), 1, "expected random selection across multiple builders")
	})

	t.Run("InvalidTargetFormat", func(t *testing.T) {
		// Clean up
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_LINUX}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID string
			}
		}
		// cdylib is not supported on Linux
		err := gqlClient.Post(mutIDOnly, &resp, client.Var("input", map[string]any{
			"targetOS":     "PLATFORM_LINUX",
			"profileID":    defaultProfileID,
			"targetFormat": "TARGET_FORMAT_CDYLIB",
		}))
		require.Error(t, err)
		assert.Contains(t, err.Error(), "not supported")
	})

	t.Run("WindowsServiceFormat", func(t *testing.T) {
		// Clean up
		graph.BuildTask.Delete().ExecX(ctx)
		graph.Builder.Delete().ExecX(ctx)

		graph.Builder.Create().
			SetSupportedTargets([]c2pb.Host_Platform{c2pb.Host_PLATFORM_WINDOWS}).
			SetUpstream("https://example.com").
			SetLastSeenAt(time.Now()).
			SaveX(ctx)

		var resp struct {
			CreateBuildTask struct {
				ID           string
				TargetFormat string
				BuildScript  string
			}
		}
		err := gqlClient.Post(`mutation createBuildTask($input: CreateBuildTaskInput!) {
			createBuildTask(input: $input) {
				id
				targetFormat
				buildScript
			}
		}`, &resp, client.Var("input", map[string]any{
			"targetOS":     "PLATFORM_WINDOWS",
			"profileID":    defaultProfileID,
			"targetFormat": "TARGET_FORMAT_WINDOWS_SERVICE",
		}))
		require.NoError(t, err)
		assert.Equal(t, "TARGET_FORMAT_WINDOWS_SERVICE", resp.CreateBuildTask.TargetFormat)
		assert.Contains(t, resp.CreateBuildTask.BuildScript, "win_service")
	})
}
