package c2

import (
	"context"
	"crypto/ed25519"
	"testing"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent/enttest"
)

func TestClaimTasks_SkipsClosedShellTasks(t *testing.T) {
	client := enttest.Open(t, "sqlite3", "file:claimshell_test?mode=memory&_fk=1")
	defer client.Close()

	ctx := context.Background()
	pub, priv, err := ed25519.GenerateKey(nil)
	require.NoError(t, err)

	usr := client.User.Create().
		SetName("operator").
		SetOauthID("oauth-claim-shell").
		SetPhotoURL("https://example.com/a.png").
		SetIsActivated(true).
		SetIsAdmin(true).
		SaveX(ctx)

	h := client.Host.Create().
		SetName("claim-host").
		SetIdentifier("claim-host-id").
		SetPlatform(c2pb.Host_PLATFORM_LINUX).
		SaveX(ctx)

	b := client.Beacon.Create().
		SetName("claim-beacon").
		SetIdentifier("claim-beacon-id").
		SetPrincipal("root").
		SetHost(h).
		SetTransport(c2pb.Transport_TRANSPORT_HTTP1).
		SaveX(ctx)

	openShell := client.Shell.Create().
		SetBeacon(b).
		SetOwner(usr).
		SetData([]byte{}).
		SaveX(ctx)

	closedShell := client.Shell.Create().
		SetBeacon(b).
		SetOwner(usr).
		SetData([]byte{}).
		SetClosedAt(time.Now().Add(-time.Minute)).
		SaveX(ctx)

	openTask := client.ShellTask.Create().
		SetShell(openShell).
		SetCreator(usr).
		SetInput("whoami").
		SetStreamID("stream-open").
		SetSequenceID(1).
		SaveX(ctx)

	closedTask := client.ShellTask.Create().
		SetShell(closedShell).
		SetCreator(usr).
		SetInput("id").
		SetStreamID("stream-closed").
		SetSequenceID(1).
		SaveX(ctx)

	srv := New(client, nil, nil, pub, priv)
	resp, err := srv.ClaimTasks(ctx, &c2pb.ClaimTasksRequest{
		Beacon: &c2pb.Beacon{
			Identifier: b.Identifier,
			Principal:  "root",
			Agent: &c2pb.Agent{
				Identifier: "imix",
			},
			Host: &c2pb.Host{
				Identifier: h.Identifier,
				Name:       h.Name,
				Platform:   c2pb.Host_PLATFORM_LINUX,
				PrimaryIp:  "127.0.0.1",
			},
			AvailableTransports: &c2pb.AvailableTransports{
				ActiveIndex: 0,
				Transports: []*c2pb.Transport{
					{
						Uri:      "http://localhost:8080",
						Interval: 5,
						Type:     c2pb.Transport_TRANSPORT_HTTP1,
					},
				},
			},
		},
	})
	require.NoError(t, err)
	require.Empty(t, resp.Tasks)

	reloadedOpen, err := client.ShellTask.Get(ctx, openTask.ID)
	require.NoError(t, err)
	assert.False(t, reloadedOpen.ClaimedAt.IsZero(), "Open shell task should be claimed")

	reloadedClosed, err := client.ShellTask.Get(ctx, closedTask.ID)
	require.NoError(t, err)
	assert.True(t, reloadedClosed.ClaimedAt.IsZero(), "Closed shell task must not be claimed")
}
