package graphql

import (
	"context"
	"sync"
	"testing"

	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/ent/shellpivot"
	"realm.pub/tavern/internal/logging"
)

type captureShellAuditPersister struct {
	mu      sync.Mutex
	entries []logging.AuditEntry
}

func (c *captureShellAuditPersister) Enqueue(e logging.AuditEntry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = append(c.entries, e)
}

func (c *captureShellAuditPersister) all() []logging.AuditEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]logging.AuditEntry, len(c.entries))
	copy(out, c.entries)
	return out
}

func TestCloseShell_LeavesPivotsOpenAndIsIdempotent(t *testing.T) {
	client := enttest.Open(t, "sqlite3", "file:closeshell_test?mode=memory&_fk=1")
	defer client.Close()

	ctx := context.Background()
	persister := &captureShellAuditPersister{}
	logging.SetAuditPersister(persister)
	defer logging.SetAuditPersister(nil)

	usr := client.User.Create().
		SetName("operator").
		SetOauthID("oauth-close-shell").
		SetPhotoURL("https://example.com/a.png").
		SetIsActivated(true).
		SetIsAdmin(true).
		SaveX(ctx)

	h := client.Host.Create().
		SetName("web-01").
		SetIdentifier("host-close-shell").
		SetPlatform(c2pb.Host_PLATFORM_LINUX).
		SaveX(ctx)

	b := client.Beacon.Create().
		SetName("beacon-alpha").
		SetIdentifier("beacon-close-shell").
		SetHost(h).
		SetTransport(c2pb.Transport_TRANSPORT_HTTP1).
		SaveX(ctx)

	sh := client.Shell.Create().
		SetBeacon(b).
		SetOwner(usr).
		SetData([]byte{}).
		SaveX(ctx)

	portal := client.Portal.Create().
		SetBeacon(b).
		SetOwner(usr).
		SaveX(ctx)

	sshPivot := client.ShellPivot.Create().
		SetShell(sh).
		SetPortal(portal).
		SetStreamID("stream-ssh-1").
		SetKind(shellpivot.KindSSH).
		SetDestination("root@10.0.0.5").
		SetPort(22).
		SaveX(ctx)

	ptyPivot := client.ShellPivot.Create().
		SetShell(sh).
		SetPortal(portal).
		SetStreamID("stream-pty-1").
		SetKind(shellpivot.KindPty).
		SetDestination("PTY").
		SetPort(0).
		SaveX(ctx)

	authedCtx := auth.ContextFromUser(ctx, usr)

	resolver := &Resolver{client: client}
	closed, err := resolver.Mutation().CloseShell(authedCtx, sh.ID)
	require.NoError(t, err)
	require.False(t, closed.ClosedAt.IsZero(), "ClosedAt should be set when closing a shell")

	// Pivots and Portal must remain open when their Shell is closed
	reloadedSSH, err := client.ShellPivot.Get(ctx, sshPivot.ID)
	require.NoError(t, err)
	assert.True(t, reloadedSSH.ClosedAt.IsZero(), "SSH pivot should remain open after CloseShell")

	reloadedPTY, err := client.ShellPivot.Get(ctx, ptyPivot.ID)
	require.NoError(t, err)
	assert.True(t, reloadedPTY.ClosedAt.IsZero(), "PTY pivot should remain open after CloseShell")

	reloadedPortal, err := client.Portal.Get(ctx, portal.ID)
	require.NoError(t, err)
	assert.True(t, reloadedPortal.ClosedAt.IsZero(), "Portal should remain open after CloseShell")

	// Calling CloseShell again should be idempotent and preserve original ClosedAt
	closedAgain, err := resolver.Mutation().CloseShell(authedCtx, sh.ID)
	require.NoError(t, err)
	assert.True(t, closedAgain.ClosedAt.Equal(closed.ClosedAt))

	// Missing shell returns an error
	_, err = resolver.Mutation().CloseShell(authedCtx, 999999)
	require.Error(t, err)

	// Verify audit entry recorded once
	entries := persister.all()
	var shellClosedCount int
	for _, entry := range entries {
		if entry.Action == "shell.closed" {
			shellClosedCount++
		}
	}
	assert.Equal(t, 1, shellClosedCount)
}

var _ = ent.Shell{}
