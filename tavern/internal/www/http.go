package www

import (
	"bytes"
	"embed"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"
	"time"

	"realm.pub/tavern/internal/logging"
)

var wwwLog = logging.For("http.www")

type Handler struct {
	fs fs.FS
}

//go:embed build
var Content embed.FS

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	fsys := h.fs
	if fsys == nil {
		fsys = Content
	}

	rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if rel != "" {
		filePath := "build/" + rel
		info, err := fs.Stat(fsys, filePath)
		if err == nil {
			if info.IsDir() {
				http.NotFound(w, r)
				return
			}
			content, readErr := fs.ReadFile(fsys, filePath)
			if readErr != nil {
				wwwLog.ErrorContext(r.Context(), "failed to read embedded asset", "path", filePath, "error", readErr)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			setContentType(w, filePath)
			http.ServeContent(w, r, filePath, time.Time{}, bytes.NewReader(content))
			return
		}
	}

	wwwLog.DebugContext(r.Context(), "serving SPA index.html fallback", "requested_path", r.URL.Path)

	index, err := fs.ReadFile(fsys, "build/index.html")
	if err != nil {
		wwwLog.ErrorContext(r.Context(), "failed to read embedded index.html", "error", err)
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(index)
}

func setContentType(w http.ResponseWriter, filePath string) {
	switch {
	case strings.HasSuffix(filePath, ".css"):
		w.Header().Set("Content-Type", "text/css")
	case strings.HasSuffix(filePath, ".js"), strings.HasSuffix(filePath, ".mjs"):
		w.Header().Set("Content-Type", "application/javascript")
	case strings.HasSuffix(filePath, ".wasm"):
		w.Header().Set("Content-Type", "application/wasm")
	case strings.HasSuffix(filePath, ".erofs"), strings.HasSuffix(filePath, ".wasm.gz"):
		w.Header().Set("Content-Type", "application/octet-stream")
	}
}

func NewHandler(_ ...*log.Logger) *Handler {
	return &Handler{fs: Content}
}

func NewHandlerWithFS(content fs.FS) *Handler {
	return &Handler{fs: content}
}
