package cdn_test

import (
	"context"
	"crypto/sha1"
	"fmt"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
)

var testStore = mem.New()

func storeFile(content []byte) string {
	key := filestorage.NewKey(filestorage.PrefixAssets)
	writer, err := testStore.NewWriter(context.Background(), key)
	if err != nil {
		panic(err)
	}
	if _, err = writer.Write(content); err != nil {
		panic(err)
	}
	if err = writer.Close(); err != nil {
		panic(err)
	}
	return key
}
func hashContent(content []byte) string { return fmt.Sprintf("%x", sha1.Sum(content)) }
