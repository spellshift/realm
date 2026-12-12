package graphql_test

import (
	"context"
	"testing"

	"github.com/99designs/gqlgen/client"
	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
	"realm.pub/tavern/internal/graphql"
	tavernhttp "realm.pub/tavern/internal/http"
	"realm.pub/tavern/tomes"
)

func TestDropAllDataDeletesFileStorage(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	store := mem.New()
	host := graph.Host.Create().SetIdentifier("storage-cleanup-host").SetPlatform(c2pb.Host_PLATFORM_LINUX).SaveX(ctx)
	fileKey := filestorage.NewKey("hostfiles")
	screenshotKey := filestorage.NewKey("screenshots")
	for _, key := range []string{fileKey, screenshotKey} {
		writer, err := store.NewWriter(ctx, key)
		require.NoError(t, err)
		_, err = writer.Write([]byte("stored content"))
		require.NoError(t, err)
		require.NoError(t, writer.Close())
	}
	graph.HostFile.Create().SetHost(host).SetPath("/stored").SetStorageKey(fileKey).SaveX(ctx)
	graph.Screenshot.Create().SetHost(host).SetName("stored.png").SetStorageKey(screenshotKey).SaveX(ctx)
	admin := graph.User.Create().SetName("storage-admin").SetOauthID("storage-admin").SetPhotoURL("https://example.com/admin.png").SetSessionToken("storage-admin-session").SetIsActivated(true).SetIsAdmin(true).SaveX(ctx)
	srv := tavernhttp.NewServer(tavernhttp.RouteMap{
		"/graphql": handler.NewDefaultServer(graphql.NewSchema(graph, tomes.NewGitImporter(graph, store), graphql.WithFileStorage(store))),
	}, tavernhttp.WithAuthentication(graph))
	gqlClient := client.New(srv, client.Path("/graphql"))
	var resp struct {
		DropAllData bool `json:"dropAllData"`
	}
	require.NoError(t, gqlClient.Post(`mutation { dropAllData }`, &resp, sessionCookieOpt(admin.SessionToken)))
	require.True(t, resp.DropAllData)
	require.Zero(t, graph.HostFile.Query().CountX(ctx))
	require.Zero(t, graph.Screenshot.Query().CountX(ctx))
	for _, key := range []string{fileKey, screenshotKey} {
		reader, err := store.NewReader(ctx, key)
		require.ErrorIs(t, err, filestorage.ErrNotFound)
		require.Nil(t, reader)
	}
}

func TestDeleteAssetDeletesFileStorage(t *testing.T) {
	ctx := context.Background()
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	store := mem.New()

	assetKey := filestorage.NewKey("assets")
	writer, err := store.NewWriter(ctx, assetKey)
	require.NoError(t, err)
	_, err = writer.Write([]byte("delete-me"))
	require.NoError(t, err)
	require.NoError(t, writer.Close())

	a := graph.Asset.Create().
		SetName("delete-storage-asset.bin").
		SetStorageKey(assetKey).
		SetSize(len("delete-me")).
		SaveX(ctx)
	admin := graph.User.Create().
		SetName("asset-admin").
		SetOauthID("asset-admin").
		SetPhotoURL("https://example.com/admin.png").
		SetSessionToken("asset-admin-session").
		SetIsActivated(true).
		SetIsAdmin(true).
		SaveX(ctx)
	srv := tavernhttp.NewServer(tavernhttp.RouteMap{
		"/graphql": handler.NewDefaultServer(graphql.NewSchema(graph, tomes.NewGitImporter(graph, store), graphql.WithFileStorage(store))),
	}, tavernhttp.WithAuthentication(graph))
	gqlClient := client.New(srv, client.Path("/graphql"))
	var resp struct {
		DeleteAsset string `json:"deleteAsset"`
	}
	require.NoError(t, gqlClient.Post(
		`mutation($id: ID!) { deleteAsset(assetID: $id) }`,
		&resp,
		client.Var("id", a.ID),
		sessionCookieOpt(admin.SessionToken),
	))
	reader, err := store.NewReader(ctx, assetKey)
	require.ErrorIs(t, err, filestorage.ErrNotFound)
	require.Nil(t, reader)
}

func TestAssetHashRemainsNonNullInGraphQLSchema(t *testing.T) {
	graph := enttest.OpenTempDB(t)
	defer graph.Close()
	store := mem.New()
	srv := tavernhttp.NewServer(tavernhttp.RouteMap{
		"/graphql": handler.NewDefaultServer(graphql.NewSchema(graph, tomes.NewGitImporter(graph, store), graphql.WithFileStorage(store))),
	}, tavernhttp.WithAuthenticationBypass(graph))
	gqlClient := client.New(srv, client.Path("/graphql"))
	var resp struct {
		Type struct {
			Fields []struct {
				Name string `json:"name"`
				Type struct {
					Kind   string `json:"kind"`
					OfType struct {
						Kind string `json:"kind"`
						Name string `json:"name"`
					} `json:"ofType"`
				} `json:"type"`
			} `json:"fields"`
		} `json:"__type"`
	}
	require.NoError(t, gqlClient.Post(`query {
		__type(name: "Asset") {
			fields {
				name
				type {
					kind
					ofType { kind name }
				}
			}
		}
	}`, &resp))
	found := false
	for _, f := range resp.Type.Fields {
		if f.Name == "hash" {
			found = true
			require.Equal(t, "NON_NULL", f.Type.Kind)
			require.Equal(t, "SCALAR", f.Type.OfType.Kind)
			require.Equal(t, "String", f.Type.OfType.Name)
		}
	}
	require.True(t, found, "Asset.hash field missing from GraphQL schema")
}
