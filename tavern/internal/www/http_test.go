package www

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestHandler_ServesEmbeddedIndexHTML(t *testing.T) {
	h := NewHandler()

	for _, path := range []string{"/", "/nonexistent-spa-route"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		resp := rec.Result()
		assert.Equal(t, http.StatusOK, resp.StatusCode, "GET %s must serve index.html", path)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		assert.Contains(t, string(body), `<div id="root">`, "GET %s must serve the React app", path)
	}
}
