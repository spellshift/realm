package filestorage_test

import (
	"context"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"google.golang.org/api/option"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/gcs"
	"realm.pub/tavern/internal/filestorage/local"
	"realm.pub/tavern/internal/filestorage/mem"
)

func fakeGCS(t *testing.T) *httptest.Server {
	t.Helper()
	var mu sync.Mutex
	objects := map[string][]byte{}
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("name")
		if name == "" {
			parts := strings.Split(r.URL.Path, "/o/")
			if len(parts) == 2 {
				name, _ = url.PathUnescape(parts[1])
			}
			if name == "" && strings.HasPrefix(r.URL.Path, "/test-bucket/") {
				name = strings.TrimPrefix(r.URL.Path, "/test-bucket/")
			}
		}
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/upload/storage/v1/"):
			if r.URL.Query().Get("uploadType") == "resumable" {
				w.Header().Set("Location", server.URL+"/upload-session?name="+url.QueryEscape(name))
				w.WriteHeader(http.StatusOK)
				return
			}
			if _, exists := objects[name]; exists {
				http.Error(w, `{"error":{"code":412,"message":"exists"}}`, http.StatusPreconditionFailed)
				return
			}
			var data []byte
			mediaType, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if mediaType == "multipart/related" {
				reader := multipart.NewReader(r.Body, params["boundary"])
				_, _ = reader.NextPart()
				part, err := reader.NextPart()
				if err != nil {
					t.Error(err)
					return
				}
				data, _ = io.ReadAll(part)
			} else {
				data, _ = io.ReadAll(r.Body)
			}
			objects[name] = data
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"name":"` + name + `"}`))
		case r.Method == http.MethodPut && r.URL.Path == "/upload-session":
			if _, exists := objects[name]; exists {
				http.Error(w, `{"error":{"code":412,"message":"exists"}}`, http.StatusPreconditionFailed)
				return
			}
			data, _ := io.ReadAll(r.Body)
			objects[name] = data
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"name":"` + name + `"}`))
		case r.Method == http.MethodGet && (strings.Contains(r.URL.Path, "/o/") || strings.HasPrefix(r.URL.Path, "/test-bucket/")):
			data, exists := objects[name]
			if !exists {
				http.Error(w, `{"error":{"code":404,"message":"not found"}}`, http.StatusNotFound)
				return
			}
			if r.URL.Query().Get("alt") == "media" || strings.HasPrefix(r.URL.Path, "/test-bucket/") {
				_, _ = w.Write(data)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"name":"` + name + `","size":"` + "4" + `"}`))
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/o/"):
			if _, exists := objects[name]; !exists {
				http.Error(w, `{"error":{"code":404,"message":"not found"}}`, http.StatusNotFound)
				return
			}
			delete(objects, name)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected GCS request: %s %s", r.Method, r.URL.String())
			http.Error(w, "unexpected", http.StatusNotFound)
		}
	}))
	return server
}

func TestStoreContract(t *testing.T) {
	ctx := context.Background()
	fake := fakeGCS(t)
	defer fake.Close()
	t.Setenv("STORAGE_EMULATOR_HOST", "")
	factories := map[string]func(t *testing.T) filestorage.Store{
		"local": func(t *testing.T) filestorage.Store {
			s, err := local.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			return s
		},
		"mem": func(t *testing.T) filestorage.Store { return mem.New() },
		"gcs": func(t *testing.T) filestorage.Store {
			s, err := gcs.New(ctx, "test-bucket", "prefix", gcs.WithClientOptions(option.WithEndpoint(fake.URL), option.WithoutAuthentication()))
			if err != nil {
				t.Fatal(err)
			}
			return s
		},
	}
	for name, factory := range factories {
		t.Run(name, func(t *testing.T) {
			s := factory(t)
			defer s.Close()
			w, err := s.NewWriter(ctx, "nested/file")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := io.Copy(w, strings.NewReader("data")); err != nil {
				t.Fatal(err)
			}
			if err := w.Close(); err != nil {
				t.Fatal(err)
			}
			if err := w.Close(); err != nil {
				t.Fatal(err)
			}
			r, err := s.NewReader(ctx, "nested/file")
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(r)
			if err != nil {
				t.Fatal(err)
			}
			_ = r.Close()
			if string(data) != "data" {
				t.Fatalf("got %q", data)
			}
			if name == "gcs" {
				duplicate, err := s.NewWriter(ctx, "nested/file")
				if err != nil {
					t.Fatal(err)
				}
				_, _ = duplicate.Write([]byte("again"))
				if err := duplicate.Close(); !errors.Is(err, filestorage.ErrAlreadyExists) {
					t.Fatalf("duplicate close: %v", err)
				}
			} else if _, err := s.NewWriter(ctx, "nested/file"); !errors.Is(err, filestorage.ErrAlreadyExists) {
				t.Fatalf("duplicate: %v", err)
			}
			aborted, err := s.NewWriter(ctx, "aborted")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = aborted.Write([]byte("partial"))
			if err := aborted.Abort(); err != nil {
				t.Fatal(err)
			}
			if err := aborted.Abort(); err != nil {
				t.Fatal(err)
			}
			if _, err := s.NewReader(ctx, "aborted"); !errors.Is(err, filestorage.ErrNotFound) {
				t.Fatalf("abort: %v", err)
			}
			if _, err := s.NewReader(ctx, "missing"); !errors.Is(err, filestorage.ErrNotFound) {
				t.Fatalf("missing: %v", err)
			}
			for _, key := range []string{"", "/x", "x/", "../x", "x/../y", "x//y", "x\\y", "x\x00y"} {
				if _, err := s.NewWriter(ctx, key); !errors.Is(err, filestorage.ErrInvalidKey) {
					t.Errorf("writer key %q: %v", key, err)
				}
				if _, err := s.NewReader(ctx, key); !errors.Is(err, filestorage.ErrInvalidKey) {
					t.Errorf("reader key %q: %v", key, err)
				}
				if err := s.Delete(ctx, key); !errors.Is(err, filestorage.ErrInvalidKey) {
					t.Errorf("delete key %q: %v", key, err)
				}
			}
			if err := s.Delete(ctx, "nested/file"); err != nil {
				t.Fatal(err)
			}
			if err := s.Delete(ctx, "nested/file"); err != nil {
				t.Fatal(err)
			}
			if _, err := s.NewReader(ctx, "nested/file"); !errors.Is(err, filestorage.ErrNotFound) {
				t.Fatalf("deleted: %v", err)
			}
			var wg sync.WaitGroup
			var mu sync.Mutex
			wins := 0
			for range 4 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					w, err := s.NewWriter(ctx, "concurrent")
					if errors.Is(err, filestorage.ErrAlreadyExists) {
						return
					}
					if err != nil {
						t.Error(err)
						return
					}
					_, _ = w.Write([]byte("data"))
					err = w.Close()
					if errors.Is(err, filestorage.ErrAlreadyExists) {
						return
					}
					if err != nil {
						t.Error(err)
						return
					}
					mu.Lock()
					wins++
					mu.Unlock()
				}()
			}
			wg.Wait()
			if wins != 1 {
				t.Fatalf("concurrent winners: %d", wins)
			}
		})
	}
}

func TestLocalConcurrentWritersAndCleanup(t *testing.T) {
	root := t.TempDir()
	s, err := local.New(root)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	wins := 0
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w, err := s.NewWriter(context.Background(), "nested/race")
			if errors.Is(err, filestorage.ErrAlreadyExists) {
				return
			}
			if err != nil {
				t.Error(err)
				return
			}
			_, _ = w.Write([]byte("data"))
			err = w.Close()
			if errors.Is(err, filestorage.ErrAlreadyExists) {
				return
			}
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			wins++
			mu.Unlock()
		}()
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("winners: %d", wins)
	}
	temps, err := filepath.Glob(filepath.Join(root, "nested", ".tmp-*"))
	if err != nil || len(temps) != 0 {
		t.Fatalf("temp files: %v, %v", temps, err)
	}
	_ = os.Remove(filepath.Join(root, "nested", "race"))
}

func TestURIDrivers(t *testing.T) {
	for _, uri := range []string{"mem://", (&url.URL{Scheme: "file", Path: t.TempDir()}).String()} {
		s, err := filestorage.New(context.Background(), uri)
		if err != nil {
			t.Fatal(err)
		}
		_ = s.Close()
	}
	if got := filestorage.Drivers(); len(got) != 3 {
		t.Fatalf("drivers: %v", got)
	}
	fake := fakeGCS(t)
	defer fake.Close()
	t.Setenv("STORAGE_EMULATOR_HOST", fake.URL)
	store, err := filestorage.New(context.Background(), "gs://test-bucket/prefix?chunk_size=262144")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
}
