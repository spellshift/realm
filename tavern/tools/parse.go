package tools

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"time"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

var log = logging.For("storage.tools")

// UploadTools traverses the provided filesystem and creates assets using the provided graph.
// It skips directories and imports files as assets to be downloaded via the CDN.
func UploadTools(ctx context.Context, graph *ent.Client, fileSystem fs.ReadDirFS, store filestorage.Store) error {
	if store == nil {
		return fmt.Errorf("file storage is not configured")
	}

	tx, err := graph.Tx(ctx)
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}

	createdCount := 0
	updatedCount := 0
	var writtenKeys []string
	var replacedKeys []string

	cleanupWritten := func() {
		deleteStoredKeys(ctx, store, writtenKeys)
	}

	if err := fs.WalkDir(fileSystem, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return fmt.Errorf("failed to traverse file system: %w", err)
		}

		// Skip directories
		if d.IsDir() {
			return nil
		}

		// Skip Go source files embedded by go:embed *
		if path == "embed.go" || path == "parse.go" || strings.HasSuffix(path, "_test.go") {
			return nil
		}

		content, err := fs.ReadFile(fileSystem, path)
		if err != nil {
			return fmt.Errorf("failed to read tool file %q: %w", path, err)
		}

		existing, err := tx.Asset.Query().
			Where(asset.NameEQ(path)).
			Only(ctx)
		if err != nil && !ent.IsNotFound(err) {
			return fmt.Errorf("failed to check if asset already exists: %w", err)
		}

		digest := sha1.Sum(content)
		hashHex := hex.EncodeToString(digest[:])
		storageMissing := false
		if existing != nil && existing.Hash == hashHex && existing.Size == len(content) && existing.StorageKey != "" {
			rc, err := store.NewReader(ctx, existing.StorageKey)
			if err == nil {
				_ = rc.Close()
				log.TraceContext(ctx, "skipping unchanged tool asset", "asset_name", path, "size", len(content))
				return nil
			}
			if !errors.Is(err, filestorage.ErrNotFound) {
				return fmt.Errorf("failed to verify tool asset %q in file storage: %w", path, err)
			}
			storageMissing = true
			log.WarnContext(ctx, "tool asset missing from file storage, re-uploading", "asset_name", path, "storage_key", existing.StorageKey)
		}

		newKey, err := writeAsset(ctx, store, content)
		if err != nil {
			return fmt.Errorf("failed to store tool asset %q: %w", path, err)
		}
		writtenKeys = append(writtenKeys, newKey)

		if existing != nil {
			_, err = tx.Asset.UpdateOneID(existing.ID).
				SetStorageKey(newKey).
				SetSize(len(content)).
				SetHash(hashHex).
				SetStatus(asset.StatusFINISHED).
				Save(ctx)
			if err != nil {
				return fmt.Errorf("failed to update tool asset %q: %w", path, err)
			}
			if !storageMissing && existing.StorageKey != "" && existing.StorageKey != newKey {
				replacedKeys = append(replacedKeys, existing.StorageKey)
			}
			updatedCount++
			log.TraceContext(ctx, "updated tool asset", "asset_name", path, "size", len(content))
		} else {
			_, err = tx.Asset.Create().
				SetName(path).
				SetStorageKey(newKey).
				SetSize(len(content)).
				SetHash(hashHex).
				SetStatus(asset.StatusFINISHED).
				Save(ctx)
			if err != nil {
				return fmt.Errorf("failed to upload tool asset %q: %w", path, err)
			}
			createdCount++
			log.TraceContext(ctx, "created tool asset", "asset_name", path, "size", len(content))
		}

		return nil
	}); err != nil {
		cleanupWritten()
		return rollback(tx, fmt.Errorf("failed to upload tools: %w", err))
	}

	if err := tx.Commit(); err != nil {
		cleanupWritten()
		return fmt.Errorf("failed to commit transaction: %w", err)
	}

	deleteStoredKeys(ctx, store, replacedKeys)

	if createdCount > 0 {
		log.InfoContext(ctx, "uploaded embedded tools", "created", createdCount, "updated", updatedCount)
	} else {
		log.DebugContext(ctx, "refreshed embedded tools", "updated", updatedCount)
	}

	return nil
}

func writeAsset(ctx context.Context, store filestorage.Store, content []byte) (string, error) {
	key := filestorage.NewKey("assets")
	writer, err := store.NewWriter(ctx, key)
	if err != nil {
		return "", err
	}
	closed := false
	defer func() {
		if !closed {
			_ = writer.Abort()
		}
	}()
	if _, err := writer.Write(content); err != nil {
		return "", err
	}
	if err := writer.Close(); err != nil {
		return "", err
	}
	closed = true
	return key, nil
}

func deleteStoredKeys(ctx context.Context, store filestorage.Store, keys []string) {
	for _, key := range keys {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		if err := store.Delete(cleanupCtx, key); err != nil {
			log.WarnContext(ctx, "failed to delete tool storage object", "storage_key", key, "error", err)
		}
		cancel()
	}
}

func rollback(tx *ent.Tx, err error) error {
	if rerr := tx.Rollback(); rerr != nil {
		err = fmt.Errorf("%w: %v", err, rerr)
	}
	return err
}
