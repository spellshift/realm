package cdn

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"realm.pub/tavern/internal/filestorage"
	"strconv"
	"strings"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/host"
	"realm.pub/tavern/internal/ent/screenshot"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/logging"
)

// NewHostScreenshotsDownloadHandler streams all screenshots for a host as a ZIP archive.
func NewHostScreenshotsDownloadHandler(graph *ent.Client, store filestorage.Store, prefix string) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		hostIDStr := strings.TrimPrefix(req.URL.Path, prefix)
		if hostIDStr == "" || hostIDStr == "." || hostIDStr == "/" || len(hostIDStr) > maxFileIDLen {
			return ErrInvalidFileID
		}
		hostID, err := strconv.Atoi(hostIDStr)
		if err != nil || hostID <= 0 {
			return ErrInvalidFileID
		}

		ctx := cdnAuditCtx(req)
		if !graph.Host.Query().Where(host.ID(hostID)).ExistX(ctx) {
			downloadLog.DebugContext(ctx, "host not found for screenshots archive", "host_id", hostID)
			return ErrFileNotFound
		}

		ids, err := graph.Screenshot.Query().
			Where(screenshot.HasHostWith(host.ID(hostID))).
			Order(ent.Desc(screenshot.FieldCreatedAt), ent.Desc(screenshot.FieldID)).
			IDs(ctx)
		if err != nil {
			downloadLog.ErrorContext(ctx, "failed to query host screenshots", "host_id", hostID, "error", err)
			return err
		}

		archive := zip.NewWriter(w)
		started := false
		setArchiveHeaders := func() {
			w.Header().Set("Content-Type", "application/zip")
			w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=host-%d-screenshots.zip", hostID))
		}
		handleArchiveError := func(err error) error {
			if !started {
				return err
			}
			downloadLog.ErrorContext(ctx, "failed to stream screenshot archive", "host_id", hostID, "error", err)
			return nil
		}
		for _, id := range ids {
			item, err := graph.Screenshot.Get(ctx, id)
			if err != nil {
				return handleArchiveError(err)
			}
			name := path.Base(strings.ReplaceAll(item.Name, "\\", "/"))
			if name == "." || name == "/" || name == "" {
				name = "screenshot.png"
			}
			rc, err := store.NewReader(ctx, item.StorageKey)
			if errors.Is(err, filestorage.ErrNotFound) {
				return handleArchiveError(ErrFileNotFound)
			}
			if err != nil {
				return handleArchiveError(err)
			}
			if !started {
				setArchiveHeaders()
			}
			started = true
			entry, err := archive.Create(fmt.Sprintf("%d-%s", id, name))
			if err != nil {
				_ = rc.Close()
				return handleArchiveError(err)
			}
			_, copyErr := io.Copy(entry, rc)
			closeErr := rc.Close()
			if copyErr != nil {
				return handleArchiveError(copyErr)
			}
			if closeErr != nil {
				return handleArchiveError(closeErr)
			}
		}
		if !started {
			setArchiveHeaders()
		}
		if err := archive.Close(); err != nil {
			return handleArchiveError(err)
		}

		logging.Audit(ctx, "cdn", "cdn.screenshot_downloaded", "host screenshots archive downloaded from CDN",
			"host_id", hostID,
			"screenshot_count", len(ids),
			"mode", "all",
		)
		return nil
	})
}
