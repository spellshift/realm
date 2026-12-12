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
		"/graphql": handler.NewDefaultServer(graphql.NewSchema(graph, tomes.NewGitImporter(graph), graphql.WithFileStorage(store))),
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
