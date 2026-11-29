package www

import (
	"bytes"
	"embed"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"

	"realm.pub/tavern/internal/logging"
)

var wwwLog = logging.For("http.www")

type Handler struct {
	fs fs.FS
}

//go:embed build build/wasm/unkernel/_chunks
var Content embed.FS

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	fsys := h.fs
	if fsys == nil {
		fsys = Content
	}

	rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if rel != "" {
		filePath := "build/" + rel
		f, err := fsys.Open(filePath)
		if err == nil {
			defer f.Close()
			info, statErr := f.Stat()
			if statErr != nil {
				wwwLog.ErrorContext(r.Context(), "failed to stat embedded asset", "path", filePath, "error", statErr)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			if info.IsDir() {
				http.NotFound(w, r)
				return
			}
			setContentType(w, filePath)
			if rs, ok := f.(io.ReadSeeker); ok {
				http.ServeContent(w, r, filePath, info.ModTime(), rs)
				return
			}
			content, readErr := io.ReadAll(f)
			if readErr != nil {
				wwwLog.ErrorContext(r.Context(), "failed to read embedded asset", "path", filePath, "error", readErr)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			http.ServeContent(w, r, filePath, info.ModTime(), bytes.NewReader(content))
			return
		}
		if isStaticAssetPath(rel) {
			http.NotFound(w, r)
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

func isStaticAssetPath(rel string) bool {
	lower := strings.ToLower(rel)
	if lower == "wasm" || strings.HasPrefix(lower, "wasm/") {
		return true
	}
	for _, ext := range []string{".wasm", ".wasm.gz", ".mjs", ".erofs", ".js", ".css", ".map"} {
		if strings.HasSuffix(lower, ext) {
			return true
		}
	}
	return false
}

func setContentType(w http.ResponseWriter, filePath string) {
	lower := strings.ToLower(filePath)
	switch {
	case strings.HasSuffix(lower, ".css"):
		w.Header().Set("Content-Type", "text/css")
	case strings.HasSuffix(lower, ".js"), strings.HasSuffix(lower, ".mjs"):
		w.Header().Set("Content-Type", "application/javascript")
	case strings.HasSuffix(lower, ".wasm"):
		w.Header().Set("Content-Type", "application/wasm")
	case strings.HasSuffix(lower, ".erofs"), strings.HasSuffix(lower, ".wasm.gz"):
		w.Header().Set("Content-Type", "application/octet-stream")
	}
}

func NewHandler(_ ...*log.Logger) *Handler {
	return &Handler{fs: Content}
}

func NewHandlerWithFS(content fs.FS) *Handler {
	return &Handler{fs: content}
}
