package cdn

import (
	"errors"
	"net/http"
	"realm.pub/tavern/internal/filestorage"
	"strconv"
	"strings"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/hostfile"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/logging"
)

// maxFileIDLen is the maximum length the string for a file id may be.
const (
	maxFileIDLen = 256
)

// NewHostFileDownloadHandler returns an HTTP handler responsible for downloading a HostFile from the CDN.
func NewHostFileDownloadHandler(graph *ent.Client, store filestorage.Store, prefix string) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		ctx := cdnAuditCtx(req)

		// Get the HostFile ID from the request URI
		fileIDStr := strings.TrimPrefix(req.URL.Path, prefix)
		if fileIDStr == "" || fileIDStr == "." || fileIDStr == "/" || len(fileIDStr) > maxFileIDLen {
			return ErrInvalidFileID
		}
		fileID, err := strconv.Atoi(fileIDStr)
		if err != nil {
			return ErrInvalidFileID
		}

		fileQuery := graph.HostFile.Query().Where(hostfile.ID(fileID))

		// If hash was provided, check to see if the file has been updated. Note that
		// http.ServeContent should handle this, but we want to avoid the expensive DB
		// query where possible.
		if hash := req.Header.Get(HeaderIfNoneMatch); hash != "" {
			exists, err := fileQuery.Clone().Where(hostfile.Hash(hash)).Exist(ctx)
			if err != nil {
				return err
			}
			if exists {
				downloadLog.DebugContext(ctx, "hostfile not modified", "host_file_id", fileID)
				return ErrFileNotModified
			}
		}

		f, err := fileQuery.WithHost().Only(ctx)
		if ent.IsNotFound(err) {
			downloadLog.DebugContext(ctx, "hostfile not found", "host_file_id", fileID)
			return ErrFileNotFound
		}
		if err != nil {
			return err
		}

		rc, err := store.NewReader(ctx, f.StorageKey)
		if errors.Is(err, filestorage.ErrNotFound) {
			return ErrFileNotFound
		}
		if err != nil {
			return err
		}
		defer rc.Close()
		w.Header().Set(HeaderEtag, f.Hash)
		w.Header().Set("Content-Type", "application/octet-stream")
		completed, err := serveChunkedReader(w, rc, f.LastModifiedAt)
		if err != nil {
			return err
		}
		if !completed {
			return nil
		}

		attrs := append(logging.TargetIntAttrs("host_file", f.ID, f.Path),
			"host_file_id", f.ID,
			"path", f.Path,
			"size", f.Size,
		)
		if f.Edges.Host != nil {
			attrs = append(attrs, "host_id", f.Edges.Host.ID)
			if f.Edges.Host.Name != "" {
				attrs = append(attrs, "host_name", f.Edges.Host.Name)
			}
		}
		logging.Audit(ctx, "cdn", "cdn.hostfile_downloaded", "host file downloaded from CDN", attrs...)

		return nil
	})
}
