package www_test

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"realm.pub/tavern/internal/www"
)

func TestWWWEmbeddedRangeAndSPAFallback(t *testing.T) {
	srv := httptest.NewServer(www.NewHandler())
	defer srv.Close()

	faviconBytes, err := www.Content.ReadFile("build/favicon.ico")
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(faviconBytes), 16)

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/favicon.ico", nil)
	require.NoError(t, err)
	req.Header.Set("Range", "bytes=0-15")

	resp, err := srv.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	assert.Equal(t, http.StatusPartialContent, resp.StatusCode)
	assert.Equal(t, "bytes", resp.Header.Get("Accept-Ranges"))
	assert.Len(t, body, 16)
	assert.Equal(t, faviconBytes[:16], body)

	indexBytes, err := www.Content.ReadFile("build/index.html")
	require.NoError(t, err)

	for _, spaPath := range []string{"/quests/nonexistent-route", "/shells/123", "/hosts/web01.corp.local"} {
		spaResp, err := srv.Client().Get(srv.URL + spaPath)
		require.NoError(t, err)
		spaBody, err := io.ReadAll(spaResp.Body)
		spaResp.Body.Close()
		require.NoError(t, err)
		assert.Equal(t, http.StatusOK, spaResp.StatusCode, spaPath)
		assert.Equal(t, indexBytes, spaBody, spaPath)
	}

	for _, missingAsset := range []string{
		"/wasm/nonexistent.wasm",
		"/wasm/nonexistent.erofs",
		"/build/wasm/eldritch_wasm_bg.wasm",
		"/assets/missing.mjs",
		"/assets/missing.wasm.gz",
		"/assets/missing.js",
		"/assets/missing.css",
		"/assets/missing.js.map",
	} {
		missResp, err := srv.Client().Get(srv.URL + missingAsset)
		require.NoError(t, err)
		missResp.Body.Close()
		assert.Equal(t, http.StatusNotFound, missResp.StatusCode, missingAsset)
	}

	rootResp, err := srv.Client().Get(srv.URL + "/")
	require.NoError(t, err)
	defer rootResp.Body.Close()

	rootBody, err := io.ReadAll(rootResp.Body)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, rootResp.StatusCode)
	assert.Equal(t, indexBytes, rootBody)

	dirResp, err := srv.Client().Get(srv.URL + "/static")
	require.NoError(t, err)
	defer dirResp.Body.Close()
	assert.Equal(t, http.StatusNotFound, dirResp.StatusCode)
}

func TestWWWUnkernelAssetRangesAndMIMETypes(t *testing.T) {
	erofsData := bytes.Repeat([]byte("0123456789abcdef"), 4)
	wasmGzData := []byte{0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef}

	fsys := fstest.MapFS{
		"build/index.html":            &fstest.MapFile{Data: []byte("<html>spa</html>")},
		"build/unkernel/rootfs.erofs": &fstest.MapFile{Data: erofsData},
		"build/unkernel/vm.wasm.gz":   &fstest.MapFile{Data: wasmGzData},
		"build/unkernel/worker.mjs":   &fstest.MapFile{Data: []byte("export default {};")},
		"build/unkernel/runtime.wasm": &fstest.MapFile{Data: []byte{0x00, 0x61, 0x73, 0x6d}},
	}

	srv := httptest.NewServer(www.NewHandlerWithFS(fsys))
	defer srv.Close()

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/unkernel/rootfs.erofs", nil)
	require.NoError(t, err)
	req.Header.Set("Range", "bytes=0-15")

	erofsResp, err := srv.Client().Do(req)
	require.NoError(t, err)
	defer erofsResp.Body.Close()

	erofsBody, err := io.ReadAll(erofsResp.Body)
	require.NoError(t, err)
	assert.Equal(t, http.StatusPartialContent, erofsResp.StatusCode)
	assert.Equal(t, "bytes", erofsResp.Header.Get("Accept-Ranges"))
	assert.Equal(t, "application/octet-stream", erofsResp.Header.Get("Content-Type"))
	assert.Equal(t, erofsData[:16], erofsBody)

	gzResp, err := srv.Client().Get(srv.URL + "/unkernel/vm.wasm.gz")
	require.NoError(t, err)
	defer gzResp.Body.Close()

	gzBody, err := io.ReadAll(gzResp.Body)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, gzResp.StatusCode)
	assert.Equal(t, "bytes", gzResp.Header.Get("Accept-Ranges"))
	assert.Equal(t, "application/octet-stream", gzResp.Header.Get("Content-Type"))
	assert.Empty(t, gzResp.Header.Get("Content-Encoding"))
	assert.Equal(t, wasmGzData, gzBody)

	mjsResp, err := srv.Client().Get(srv.URL + "/unkernel/worker.mjs")
	require.NoError(t, err)
	defer mjsResp.Body.Close()
	assert.Equal(t, http.StatusOK, mjsResp.StatusCode)
	assert.Equal(t, "application/javascript", mjsResp.Header.Get("Content-Type"))

	wasmResp, err := srv.Client().Get(srv.URL + "/unkernel/runtime.wasm")
	require.NoError(t, err)
	defer wasmResp.Body.Close()
	assert.Equal(t, http.StatusOK, wasmResp.StatusCode)
	assert.Equal(t, "application/wasm", wasmResp.Header.Get("Content-Type"))

	dirResp, err := srv.Client().Get(srv.URL + "/unkernel/")
	require.NoError(t, err)
	defer dirResp.Body.Close()
	assert.Equal(t, http.StatusNotFound, dirResp.StatusCode)
}

func TestWWWEmbeddedUnkernelAssets(t *testing.T) {
	srv := httptest.NewServer(www.NewHandler())
	defer srv.Close()

	for _, jsPath := range []string{
		"/wasm/unkernel/web.mjs",
		"/wasm/unkernel/_chunks/core.mjs",
	} {
		resp, err := srv.Client().Get(srv.URL + jsPath)
		require.NoError(t, err)
		body, readErr := io.ReadAll(resp.Body)
		resp.Body.Close()
		require.NoError(t, readErr)
		assert.Equal(t, http.StatusOK, resp.StatusCode, jsPath)
		assert.Equal(t, "application/javascript", resp.Header.Get("Content-Type"), jsPath)
		assert.NotEmpty(t, body, jsPath)
	}

	gzResp, err := srv.Client().Get(srv.URL + "/wasm/unkernel/unkernel.wasm.gz")
	require.NoError(t, err)
	gzBody, err := io.ReadAll(gzResp.Body)
	gzResp.Body.Close()
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, gzResp.StatusCode)
	assert.Equal(t, "application/octet-stream", gzResp.Header.Get("Content-Type"))
	assert.Empty(t, gzResp.Header.Get("Content-Encoding"))
	require.GreaterOrEqual(t, len(gzBody), 2)
	assert.Equal(t, []byte{0x1f, 0x8b}, gzBody[:2])

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/wasm/unkernel/kali.erofs", nil)
	require.NoError(t, err)
	req.Header.Set("Range", "bytes=0-63")

	erofsResp, err := srv.Client().Do(req)
	require.NoError(t, err)
	erofsBody, err := io.ReadAll(erofsResp.Body)
	erofsResp.Body.Close()
	require.NoError(t, err)
	assert.Equal(t, http.StatusPartialContent, erofsResp.StatusCode)
	assert.Equal(t, "bytes", erofsResp.Header.Get("Accept-Ranges"))
	assert.Equal(t, "application/octet-stream", erofsResp.Header.Get("Content-Type"))
	assert.Len(t, erofsBody, 64)
	assert.Equal(t, []byte("KWDISTRO"), erofsBody[:8])
	assert.Equal(t, []byte("kali\x00"), erofsBody[32:37])
}
