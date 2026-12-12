package cdn

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type failingReader struct{ sent bool }

func (r *failingReader) Read(p []byte) (int, error) {
	if r.sent {
		return 0, errors.New("read failure")
	}
	r.sent = true
	return copy(p, "binary-prefix"), nil
}

func TestServeChunkedReaderAfterWriteError(t *testing.T) {
	w := httptest.NewRecorder()
	completed, err := serveChunkedReader(w, &failingReader{}, time.Time{})
	require.NoError(t, err)
	require.False(t, completed)
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "binary-prefix", w.Body.String())
}

func TestServeChunkedReaderBeforeWriteError(t *testing.T) {
	w := httptest.NewRecorder()
	want := errors.New("read failure")
	completed, err := serveChunkedReader(w, &errorReader{err: want}, time.Time{})
	require.ErrorIs(t, err, want)
	require.False(t, completed)
	require.Empty(t, w.Body.String())
}

type errorReader struct{ err error }

func (r *errorReader) Read([]byte) (int, error) { return 0, r.err }
