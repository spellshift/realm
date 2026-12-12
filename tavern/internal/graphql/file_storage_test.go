package graphql

import (
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestWithFileStorage(t *testing.T) {
	store := mem.New()
	resolver := &Resolver{}
	WithFileStorage(store)(resolver)
	require.Same(t, store, resolver.fileStore)
}
