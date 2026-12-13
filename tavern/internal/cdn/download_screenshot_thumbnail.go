package cdn

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/host"
	"realm.pub/tavern/internal/ent/screenshot"
	appErrors "realm.pub/tavern/internal/errors"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

// NewScreenshotThumbnailDownloadHandler streams the low resolution thumbnail of a Screenshot
// from the CDN. If the screenshot does not have a generated thumbnail (e.g. it was created
// before thumbnails were introduced, or its content could not be decoded as an image), the
// full resolution content is served instead.
func NewScreenshotThumbnailDownloadHandler(graph *ent.Client, store filestorage.Store, prefix string) http.Handler {
	return appErrors.WrapHandler(func(w http.ResponseWriter, req *http.Request) error {
		if store == nil {
			return errFileStorageUnavailable
		}
		screenshotIDStr := strings.TrimPrefix(req.URL.Path, prefix)
		if screenshotIDStr == "" || screenshotIDStr == "." || screenshotIDStr == "/" || len(screenshotIDStr) > maxFileIDLen {
			return ErrInvalidFileID
		}
		screenshotID, err := strconv.Atoi(screenshotIDStr)
		if err != nil || screenshotID <= 0 {
			return ErrInvalidFileID
		}

		ctx := cdnAuditCtx(req)

		screenshotQuery := graph.Screenshot.Query().Where(screenshot.ID(screenshotID))

		// If hash was provided, check to see if the file has been updated.
		if hash := req.Header.Get(HeaderIfNoneMatch); hash != "" {
			exists, err := screenshotQuery.Clone().Where(screenshot.Hash(hash)).Exist(ctx)
			if err != nil {
				return err
			}
			if exists {
				downloadLog.DebugContext(ctx, "screenshot thumbnail not modified", "screenshot_id", screenshotID)
				return ErrFileNotModified
			}
		}

		// Only load the fields needed to serve the thumbnail. The (potentially much larger)
		// full resolution content is loaded separately, and only as a fallback for screenshots
		// that have no thumbnail generated.
		item, err := screenshotQuery.Clone().
			Select(screenshot.FieldHash, screenshot.FieldCreatedAt, screenshot.FieldThumbnail, screenshot.FieldName, screenshot.FieldStorageKey).
			WithHost(func(hq *ent.HostQuery) {
				hq.Select(host.FieldID)
			}).
			Only(ctx)
		if ent.IsNotFound(err) {
			downloadLog.DebugContext(ctx, "screenshot thumbnail not found", "screenshot_id", screenshotID)
			return ErrFileNotFound
		}
		if err != nil {
			return err
		}

		if len(item.Thumbnail) > 0 {
			w.Header().Set(HeaderEtag, item.Hash)
			w.Header().Set("Content-Type", "image/png")
			serveChunkedContent(w, item.Thumbnail, item.CreatedAt)
		} else {
			rc, err := store.NewReader(ctx, item.StorageKey)
			if errors.Is(err, filestorage.ErrNotFound) {
				return ErrFileNotFound
			}
			if err != nil {
				return err
			}
			defer rc.Close()

			w.Header().Set(HeaderEtag, item.Hash)
			w.Header().Set("Content-Type", "image/png")
			completed, err := serveChunkedReader(w, rc, item.CreatedAt)
			if err != nil {
				return err
			}
			if !completed {
				return nil
			}
		}

		attrs := append(logging.TargetIntAttrs("screenshot", screenshotID, item.Name),
			"screenshot_id", screenshotID,
			"mode", "thumbnail",
		)
		if item.Edges.Host != nil {
			attrs = append(attrs, "host_id", item.Edges.Host.ID)
		}
		logging.Audit(ctx, "cdn", "cdn.screenshot_downloaded", "screenshot thumbnail downloaded from CDN", attrs...)

		return nil
	})
}
