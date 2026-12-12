package cdn

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

// HeaderIfNoneMatch is the name of the header the client should set if they wish to only download the asset if it has been modified since the provided hash.
// HeaderEtag is set by the server to the hash of the downloaded asset.
const (
	HeaderIfNoneMatch = "If-None-Match"
	HeaderEtag        = "Etag"
)

// MaxChunkSize is the maximum number of bytes written in a single chunk when serving downloads.
// This is set to 31MB to accommodate GCP's 32MB response size limit.
var MaxChunkSize = 31 * 1024 * 1024

var errFileStorageUnavailable = errors.New("file storage is not configured")

// serveChunkedContent writes the content to w in chunks of at most MaxChunkSize bytes,
// flushing after each chunk to ensure data is sent to the client incrementally.
// By not setting Content-Length, Go's net/http automatically uses Transfer-Encoding: chunked,
// which bypasses GCP Cloud Run's 32 MiB response size limit.
func serveChunkedContent(w http.ResponseWriter, content []byte, modTime time.Time) {
	if !modTime.IsZero() {
		w.Header().Set("Last-Modified", modTime.UTC().Format(http.TimeFormat))
	}

	for offset := 0; offset < len(content); offset += MaxChunkSize {
		end := offset + MaxChunkSize
		if end > len(content) {
			end = len(content)
		}
		if _, err := w.Write(content[offset:end]); err != nil {
			return
		}
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
}

// NewDownloadHandler returns an HTTP handler responsible for downloading a asset from the CDN.
func NewDownloadHandler(graph *ent.Client, store filestorage.Store, prefix string) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		ctx := cdnAuditCtx(req)

		// Get the Asset name from the request URI
		assetName := strings.TrimPrefix(req.URL.Path, prefix)
		if assetName == "" || assetName == "." || assetName == "/" {
			return ErrInvalidFileName
		}

		assetQuery := graph.Asset.Query().Where(asset.Name(assetName), asset.StatusEQ(asset.StatusFINISHED))

		// If hash was provided, check to see if the asset has been updated. Note that
		// http.ServeContent should handle this, but we want to avoid the expensive DB
		// query where possible.
		if hash := req.Header.Get(HeaderIfNoneMatch); hash != "" {
			exists, err := assetQuery.Clone().Where(asset.Hash(hash)).Exist(ctx)
			if err != nil {
				return err
			}
			if exists {
				downloadLog.DebugContext(ctx, "asset not modified", "asset_name", assetName)
				return ErrFileNotModified
			}
		}

		a, err := assetQuery.Only(ctx)
		if ent.IsNotFound(err) {
			downloadLog.DebugContext(ctx, "asset not found", "asset_name", assetName)
			return ErrFileNotFound
		}
		if err != nil {
			return err
		}
		if a.Status != asset.StatusFINISHED {
			return ErrFileNotFound
		}

		rc, err := store.NewReader(ctx, a.StorageKey)
		if errors.Is(err, filestorage.ErrNotFound) {
			return ErrFileNotFound
		}
		if err != nil {
			return err
		}
		defer rc.Close()

		// Set Etag to hash of asset
		w.Header().Set(HeaderEtag, a.Hash)

		// Set Content-Type and serve content in chunks
		w.Header().Set("Content-Type", "application/octet-stream")
		completed, err := serveChunkedReader(w, rc, a.LastModifiedAt)
		if err != nil {
			return err
		}
		if !completed {
			return nil
		}

		logging.Audit(ctx, "cdn", "cdn.asset_downloaded", "asset downloaded from CDN",
			logging.AssetAttrs(a.ID, a.Name, a.Hash, a.Size)...,
		)
		return nil
	})
}

func serveChunkedReader(w http.ResponseWriter, r io.Reader, modTime time.Time) (bool, error) {
	if !modTime.IsZero() {
		w.Header().Set("Last-Modified", modTime.UTC().Format(http.TimeFormat))
	}
	chunkSize := MaxChunkSize
	if chunkSize <= 0 {
		return false, io.ErrShortBuffer
	}
	bufferSize := min(64*1024, chunkSize)
	buf := make([]byte, bufferSize)
	sinceFlush := 0
	wroteAny := false
	handleStreamError := func(err error) (bool, error) {
		if !wroteAny {
			return false, err
		}
		downloadLog.Error("failed to stream download", "error", err)
		return false, nil
	}
	for {
		limit := min(len(buf), chunkSize-sinceFlush)
		n, err := r.Read(buf[:limit])
		if n > 0 {
			written, werr := w.Write(buf[:n])
			wroteAny = wroteAny || written > 0
			if werr != nil {
				return handleStreamError(werr)
			}
			if written != n {
				return handleStreamError(io.ErrShortWrite)
			}
			sinceFlush += n
			if sinceFlush == chunkSize {
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
				sinceFlush = 0
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return handleStreamError(err)
		}
	}
	if sinceFlush > 0 {
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	return true, nil
}
