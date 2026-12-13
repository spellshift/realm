package cdn

import (
	"errors"
	"net/http"
	"realm.pub/tavern/internal/filestorage"
	"strconv"
	"strings"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/screenshot"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/logging"
)

// NewScreenshotDownloadHandler returns an HTTP handler responsible for downloading a Screenshot from the CDN.
func NewScreenshotDownloadHandler(graph *ent.Client, store filestorage.Store, prefix string) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		ctx := cdnAuditCtx(req)

		// Get the Screenshot ID from the request URI
		fileIDStr := strings.TrimPrefix(req.URL.Path, prefix)
		if fileIDStr == "" || fileIDStr == "." || fileIDStr == "/" || len(fileIDStr) > maxFileIDLen {
			return ErrInvalidFileID
		}
		fileID, err := strconv.Atoi(fileIDStr)
		if err != nil {
			return ErrInvalidFileID
		}

		fileQuery := graph.Screenshot.Query().Where(screenshot.ID(fileID))

		// If hash was provided, check to see if the file has been updated.
		if hash := req.Header.Get(HeaderIfNoneMatch); hash != "" {
			exists, err := fileQuery.Clone().Where(screenshot.Hash(hash)).Exist(ctx)
			if err != nil {
				return err
			}
			if exists {
				downloadLog.DebugContext(ctx, "screenshot not modified", "screenshot_id", fileID)
				return ErrFileNotModified
			}
		}

		f, err := fileQuery.WithHost().Only(ctx)
		if ent.IsNotFound(err) {
			downloadLog.DebugContext(ctx, "screenshot not found", "screenshot_id", fileID)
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
		w.Header().Set("Content-Type", "image/png")
		completed, err := serveChunkedReader(w, rc, f.CreatedAt)
		if err != nil {
			return err
		}
		if !completed {
			return nil
		}

		attrs := append(logging.TargetIntAttrs("screenshot", f.ID, f.Name),
			"screenshot_id", f.ID,
			"mode", "single",
		)
		if f.Edges.Host != nil {
			attrs = append(attrs, "host_id", f.Edges.Host.ID)
		}
		logging.Audit(ctx, "cdn", "cdn.screenshot_downloaded", "screenshot downloaded from CDN", attrs...)

		return nil
	})
}
