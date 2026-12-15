package cdn

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/host"
	"realm.pub/tavern/internal/ent/screenshot"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

type zipStreamWriter struct {
	w           http.ResponseWriter
	contentDisp string
	started     bool
}

func (zw *zipStreamWriter) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if !zw.started {
		zw.w.Header().Set("Content-Type", "application/zip")
		zw.w.Header().Set("Content-Disposition", zw.contentDisp)
		zw.started = true
	}
	return zw.w.Write(p)
}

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
		hostExists, err := graph.Host.Query().Where(host.ID(hostID)).Exist(ctx)
		if err != nil {
			return err
		}
		if !hostExists {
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

		stream := &zipStreamWriter{
			w:           w,
			contentDisp: fmt.Sprintf("attachment; filename=host-%d-screenshots.zip", hostID),
		}
		handleArchiveError := func(err error, httpErr error, msg string, attrs ...any) error {
			attrs = append([]any{"host_id", hostID, "error", err}, attrs...)
			downloadLog.ErrorContext(ctx, msg, attrs...)
			if stream.started {
				return nil
			}
			if httpErr != nil {
				return httpErr
			}
			return err
		}

		archive := zip.NewWriter(stream)
		for _, id := range ids {
			item, err := graph.Screenshot.Get(ctx, id)
			if err != nil {
				var httpErr error
				if ent.IsNotFound(err) {
					httpErr = ErrFileNotFound
				}
				return handleArchiveError(err, httpErr, "failed to load screenshot for archive", "screenshot_id", id)
			}
			rc, err := store.NewReader(ctx, item.StorageKey)
			if errors.Is(err, filestorage.ErrNotFound) {
				if stream.started {
					downloadLog.ErrorContext(ctx, "screenshot content missing from file storage mid-archive", "host_id", hostID, "screenshot_id", id, "storage_key", item.StorageKey)
					return nil
				}
				return ErrFileNotFound
			}
			if err != nil {
				return handleArchiveError(err, ErrDownloadUnavailable, "failed to open screenshot from file storage for archive", "screenshot_id", id, "storage_key", item.StorageKey)
			}
			name := path.Base(strings.ReplaceAll(item.Name, "\\", "/"))
			if name == "." || name == "/" || name == "" {
				name = "screenshot.png"
			}
			entry, err := archive.Create(fmt.Sprintf("%d-%s", id, name))
			if err != nil {
				_ = rc.Close()
				return handleArchiveError(err, ErrDownloadUnavailable, "failed to create screenshot archive entry", "screenshot_id", id)
			}
			_, copyErr := io.Copy(entry, rc)
			closeErr := rc.Close()
			if copyErr != nil {
				return handleArchiveError(copyErr, ErrDownloadUnavailable, "failed to stream screenshot into archive", "screenshot_id", id, "storage_key", item.StorageKey)
			}
			if closeErr != nil {
				return handleArchiveError(closeErr, ErrDownloadUnavailable, "failed to close screenshot reader for archive", "screenshot_id", id, "storage_key", item.StorageKey)
			}
		}
		if err := archive.Close(); err != nil {
			return handleArchiveError(err, ErrDownloadUnavailable, "failed to finalize screenshots archive")
		}

		logging.Audit(ctx, "cdn", "cdn.screenshot_downloaded", "host screenshots archive downloaded from CDN",
			"host_id", hostID,
			"screenshot_count", len(ids),
			"mode", "all",
		)
		return nil
	})
}
