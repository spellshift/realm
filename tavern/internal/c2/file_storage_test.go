package c2

import (
	"testing"

	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestWithFileStorage(t *testing.T) {
	store := mem.New()
	server := New(nil, nil, nil, nil, nil, WithFileStorage(store))
	require.Same(t, store, server.fileStore)
}
