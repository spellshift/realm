package graphql

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"time"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

type byteCounter struct {
	n int64
}

func (c *byteCounter) Write(p []byte) (int, error) {
	c.n += int64(len(p))
	return len(p), nil
}

func createBundle(ctx context.Context, client *ent.Client, store filestorage.Store, bundleAssets []*ent.Asset) (*ent.Asset, string, error) {
	// Calculate Bundle Hash
	bundleHash := newBundleHashDigest(bundleAssets...)
	bundleName := fmt.Sprintf("Bundle-%s", bundleHash)

	// Check if bundle exists
	bundle, err := client.Asset.Query().
		Where(asset.Name(bundleName)).
		First(ctx)
	if err != nil && !ent.IsNotFound(err) {
		return nil, "", fmt.Errorf("failed to query tome bundle: %w", err)
	}

	// Return existing bundle without rewriting storage
	if bundle != nil && err == nil {
		return bundle, "", nil
	}

	if store == nil {
		return nil, "", fmt.Errorf("file storage is not configured")
	}

	bundleKey := filestorage.NewKey("assets")
	writer, err := store.NewWriter(ctx, bundleKey)
	if err != nil {
		return nil, "", fmt.Errorf("failed to open tome bundle storage: %w", err)
	}
	writerClosed := false
	defer func() {
		if !writerClosed {
			_ = writer.Abort()
		}
	}()

	hasher := sha1.New()
	counter := &byteCounter{}
	if err := encodeBundle(ctx, io.MultiWriter(writer, hasher, counter), store, bundleAssets...); err != nil {
		return nil, "", fmt.Errorf("failed to encode tome bundle: %w", err)
	}
	if err := writer.Close(); err != nil {
		return nil, "", fmt.Errorf("failed to close tome bundle storage: %w", err)
	}
	writerClosed = true

	bundle, err = client.Asset.Create().
		SetName(bundleName).
		SetStorageKey(bundleKey).
		SetHash(hex.EncodeToString(hasher.Sum(nil))).
		SetSize(int(counter.n)).
		SetStatus(asset.StatusFINISHED).
		Save(ctx)
	if err != nil {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		if delErr := store.Delete(cleanupCtx, bundleKey); delErr != nil {
			logging.For("graphql").WarnContext(ctx, "failed to delete orphaned bundle object", "storage_key", bundleKey, "error", delErr)
		}
		cancel()
		if ent.IsConstraintError(err) {
			existing, qErr := client.Asset.Query().
				Where(asset.Name(bundleName)).
				First(ctx)
			if qErr == nil && existing != nil {
				return existing, "", nil
			}
		}
		return nil, "", fmt.Errorf("failed to create tome bundle: %w", err)
	}
	if bundle == nil {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		if delErr := store.Delete(cleanupCtx, bundleKey); delErr != nil {
			logging.For("graphql").WarnContext(ctx, "failed to delete orphaned bundle object", "storage_key", bundleKey, "error", delErr)
		}
		cancel()
		return nil, "", fmt.Errorf("failed to create tome bundle: nil asset returned")
	}

	return bundle, bundleKey, nil
}

func encodeBundle(ctx context.Context, dst io.Writer, store filestorage.Store, assets ...*ent.Asset) error {
	gw := gzip.NewWriter(dst)
	tw := tar.NewWriter(gw)
	for _, a := range assets {
		if err := writeAssetToBundle(ctx, tw, store, a); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return fmt.Errorf("failed to close tar writer: %w", err)
	}
	if err := gw.Close(); err != nil {
		return fmt.Errorf("failed to close gzip writer: %w", err)
	}
	return nil
}

func writeAssetToBundle(ctx context.Context, tw *tar.Writer, store filestorage.Store, a *ent.Asset) error {
	rc, err := store.NewReader(ctx, a.StorageKey)
	if err != nil {
		return fmt.Errorf("failed to open asset (%q;%q): %w", a.Name, a.Hash, err)
	}
	defer rc.Close()

	hdr := &tar.Header{
		Name: a.Name,
		Mode: 0644,
		Size: int64(a.Size),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return fmt.Errorf("failed to write header (%q;%q): %w", a.Name, a.Hash, err)
	}
	written, err := io.Copy(tw, rc)
	if err != nil {
		return fmt.Errorf("failed to write asset (%q;%q): %w", a.Name, a.Hash, err)
	}
	if written != int64(a.Size) {
		return fmt.Errorf("asset (%q;%q) truncated in storage: read %d bytes, expected %d", a.Name, a.Hash, written, a.Size)
	}
	return nil
}

func newBundleHashDigest(assets ...*ent.Asset) string {
	hashes := make([]string, 0, len(assets))
	for _, a := range assets {
		hashes = append(hashes, a.Hash)
	}

	data := []byte(strings.Join(hashes, ""))
	hash := sha1.Sum(data)
	return hex.EncodeToString(hash[:])
}
