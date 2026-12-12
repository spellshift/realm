package cdn

import (
	"context"
	"crypto/md5"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

// DefaultMaxUploadSize defines the maximum number of bytes an uploaded asset can be.
const DefaultMaxUploadSize = 512 * 1024 * 1024 // 512MB
// MaxMemory defines the max memory used when parsing the multipart form
const MaxMemory = 64 * 1024 * 1024 // 64MB

// NewUploadHandler returns an HTTP handler responsible for uploading an asset to the CDN.
func NewUploadHandler(graph *ent.Client, store filestorage.Store) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		ctx := cdnAuditCtx(req)

		// 1. Parse the multipart form using a smaller memory footprint
		if err := req.ParseMultipartForm(MaxMemory); err != nil {
			return err
		}

		assetName := req.PostFormValue("fileName")
		if assetName == "" {
			return ErrInvalidFileName
		}

		// 2. Extract and validate chunk metadata
		chunkIndex, totalChunks, err := parseChunkMetadata(req.PostFormValue("chunkIndex"), req.PostFormValue("totalChunks"))
		if err != nil {
			return err
		}

		// 3. Get the Asset content chunk
		file, _, err := req.FormFile("fileContent")
		if err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidFileContent, err)
		}
		defer file.Close()

		// Get the creator
		var creatorID *int
		creatorSuffix := "anon"
		if creator := auth.UserFromContext(ctx); creator != nil {
			creatorID = &creator.ID
			creatorSuffix = strconv.Itoa(creator.ID)
		}

		// 4. Create a unique temporary file path for this specific upload
		// Hashing the name + creator ensures no path traversal issues and groups chunks correctly
		hashInput := fmt.Sprintf("%s_%s", creatorSuffix, assetName)
		hash := md5.Sum([]byte(hashInput))
		tempFileName := hex.EncodeToString(hash[:])
		tempFilePath := filepath.Join(os.TempDir(), tempFileName)
		metaFilePath := tempFilePath + ".meta"

		// If it's the first chunk, ensure we start with a fresh file (in case of a previous failed upload).
		// For subsequent chunks, verify the chunk index matches the expected sequence in the sidecar file.
		if chunkIndex == 0 {
			_ = os.Remove(tempFilePath)
			_ = os.Remove(metaFilePath)
		} else {
			if err := verifyNextChunk(metaFilePath, chunkIndex, totalChunks); err != nil {
				return err
			}
		}

		// Open temp file in append mode
		tempFile, err := os.OpenFile(tempFilePath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
		if err != nil {
			uploadLog.ErrorContext(ctx, "failed to open temporary upload file", "asset_name", assetName, "error", err)
			return fmt.Errorf("failed to open temp file: %v", err)
		}

		// Write the current chunk to the temp file
		if _, err := io.Copy(tempFile, file); err != nil {
			_ = tempFile.Close()
			uploadLog.ErrorContext(ctx, "failed to write upload chunk", "asset_name", assetName, "chunk_index", chunkIndex, "error", err)
			return fmt.Errorf("failed to write chunk: %v", err)
		}
		if err := tempFile.Close(); err != nil {
			uploadLog.ErrorContext(ctx, "failed to close temporary upload file", "asset_name", assetName, "chunk_index", chunkIndex, "error", err)
			return fmt.Errorf("failed to close temp file: %w", err)
		}

		// 5. If this is NOT the last chunk, record the next expected chunk and return early
		if chunkIndex < totalChunks-1 {
			metaContent := fmt.Sprintf("%d %d", chunkIndex+1, totalChunks)
			if err := os.WriteFile(metaFilePath, []byte(metaContent), 0644); err != nil {
				uploadLog.ErrorContext(ctx, "failed to write upload chunk metadata", "asset_name", assetName, "chunk_index", chunkIndex, "error", err)
				return fmt.Errorf("failed to write chunk metadata: %w", err)
			}
			uploadLog.DebugContext(ctx, "received asset upload chunk", "asset_name", assetName, "chunk_index", chunkIndex, "total_chunks", totalChunks)
			w.WriteHeader(http.StatusOK)
			fmt.Fprintf(w, `{"status":"chunk %d received"}`, chunkIndex)
			return nil
		}

		// 6. On the final chunk, stream the assembled temp file into file storage.
		defer os.Remove(tempFilePath)
		defer os.Remove(metaFilePath)

		assembledFile, err := os.Open(tempFilePath)
		if err != nil {
			uploadLog.ErrorContext(ctx, "failed to open assembled upload file", "asset_name", assetName, "error", err)
			return fmt.Errorf("failed to open complete file: %w", err)
		}
		defer assembledFile.Close()

		if fi, err := assembledFile.Stat(); err == nil && fi.Size() > DefaultMaxUploadSize {
			return ErrFileTooLarge
		}

		newKey := filestorage.NewKey("assets")
		writer, err := store.NewWriter(ctx, newKey)
		if err != nil {
			uploadLog.ErrorContext(ctx, "failed to open file storage writer", "asset_name", assetName, "error", err)
			return fmt.Errorf("failed to open file storage: %w", err)
		}
		defer writer.Abort()

		hasher := sha1.New()
		written, err := io.Copy(io.MultiWriter(writer, hasher), io.LimitReader(assembledFile, DefaultMaxUploadSize+1))
		if err != nil {
			uploadLog.ErrorContext(ctx, "failed to stream upload to file storage", "asset_name", assetName, "error", err)
			return fmt.Errorf("failed to store file content: %w", err)
		}
		if written > DefaultMaxUploadSize {
			return ErrFileTooLarge
		}
		if err := writer.Close(); err != nil {
			uploadLog.ErrorContext(ctx, "failed to close file storage writer", "asset_name", assetName, "error", err)
			return fmt.Errorf("failed to finalize file storage: %w", err)
		}
		hashHex := hex.EncodeToString(hasher.Sum(nil))

		deleteKey := func(key string, msg string) {
			cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			if delErr := store.Delete(cleanupCtx, key); delErr != nil {
				uploadLog.WarnContext(ctx, msg, "asset_name", assetName, "storage_key", key, "error", delErr)
			}
		}

		tx, err := graph.Tx(ctx)
		if err != nil {
			deleteKey(newKey, "failed to delete orphaned upload object")
			return fmt.Errorf("failed to begin transaction: %w", err)
		}
		defer tx.Rollback()

		existing, err := tx.Asset.Query().Where(asset.Name(assetName)).Only(ctx)
		if err != nil && !ent.IsNotFound(err) {
			deleteKey(newKey, "failed to delete orphaned upload object")
			return fmt.Errorf("failed to query existing asset: %w", err)
		}

		overwritten := existing != nil
		var oldKey string
		var savedAsset *ent.Asset
		if overwritten {
			oldKey = existing.StorageKey
			savedAsset, err = tx.Asset.UpdateOneID(existing.ID).
				SetStorageKey(newKey).
				SetSize(int(written)).
				SetHash(hashHex).
				SetStatus(asset.StatusFINISHED).
				SetNillableCreatorID(creatorID).
				Save(ctx)
			if err != nil {
				deleteKey(newKey, "failed to delete orphaned upload object")
				return fmt.Errorf("failed to update asset: %w", err)
			}
		} else {
			savedAsset, err = tx.Asset.Create().
				SetName(assetName).
				SetStorageKey(newKey).
				SetSize(int(written)).
				SetHash(hashHex).
				SetStatus(asset.StatusFINISHED).
				SetNillableCreatorID(creatorID).
				Save(ctx)
			if err != nil {
				deleteKey(newKey, "failed to delete orphaned upload object")
				return fmt.Errorf("failed to create asset: %w", err)
			}
		}
		if err := tx.Commit(); err != nil {
			deleteKey(newKey, "failed to delete orphaned upload object")
			return fmt.Errorf("failed to commit asset upload: %w", err)
		}

		if oldKey != "" && oldKey != newKey {
			deleteKey(oldKey, "failed to delete replaced asset object")
		}

		auditAttrs := append(
			logging.AssetAttrs(savedAsset.ID, savedAsset.Name, savedAsset.Hash, savedAsset.Size),
			"overwritten", overwritten,
		)
		logging.Audit(ctx, "cdn", "cdn.asset_uploaded", "asset uploaded to CDN", auditAttrs...)

		// Respond with JSON of the asset ID
		w.WriteHeader(http.StatusOK)
		fmt.Fprintf(w, `{"data":{"asset":{"id":%d}}}`, savedAsset.ID)
		return nil
	})
}

func parseChunkMetadata(chunkIndexStr, totalChunksStr string) (int, int, error) {
	if chunkIndexStr == "" && totalChunksStr == "" {
		return 0, 1, nil
	}
	if chunkIndexStr == "" || totalChunksStr == "" {
		return 0, 0, ErrInvalidChunk
	}
	chunkIndex, err := strconv.Atoi(chunkIndexStr)
	if err != nil {
		return 0, 0, ErrInvalidChunk
	}
	totalChunks, err := strconv.Atoi(totalChunksStr)
	if err != nil {
		return 0, 0, ErrInvalidChunk
	}
	if chunkIndex < 0 || totalChunks < 1 || chunkIndex >= totalChunks {
		return 0, 0, ErrInvalidChunk
	}
	return chunkIndex, totalChunks, nil
}

func verifyNextChunk(metaFilePath string, chunkIndex, totalChunks int) error {
	raw, err := os.ReadFile(metaFilePath)
	if err != nil {
		return ErrInvalidChunk
	}
	var expectedIndex, expectedTotal int
	if n, err := fmt.Sscanf(string(raw), "%d %d", &expectedIndex, &expectedTotal); err != nil || n != 2 {
		return ErrInvalidChunk
	}
	if chunkIndex != expectedIndex || totalChunks != expectedTotal {
		return ErrInvalidChunk
	}
	return nil
}
