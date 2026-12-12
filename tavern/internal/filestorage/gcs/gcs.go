package gcs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"

	"cloud.google.com/go/storage"
	"google.golang.org/api/googleapi"
	"google.golang.org/api/option"
	"realm.pub/tavern/internal/filestorage"
)

type Store struct {
	client    *storage.Client
	bucket    *storage.BucketHandle
	prefix    string
	chunkSize int
}
type settings struct {
	clientOptions []option.ClientOption
	chunkSize     int
}
type Option func(*settings)

func WithClientOptions(opts ...option.ClientOption) Option {
	return func(s *settings) { s.clientOptions = append(s.clientOptions, opts...) }
}
func WithChunkSize(n int) Option { return func(s *settings) { s.chunkSize = n } }

type driver struct{}

func (driver) Open(ctx context.Context, uri *url.URL) (filestorage.Store, error) {
	if uri.Host == "" {
		return nil, fmt.Errorf("gcs: missing bucket")
	}
	query, err := url.ParseQuery(uri.RawQuery)
	if err != nil {
		return nil, err
	}
	for name := range query {
		if name != "chunk_size" {
			return nil, fmt.Errorf("gcs: unsupported query parameter %q", name)
		}
	}
	var opts []Option
	if raw := query.Get("chunk_size"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil {
			return nil, fmt.Errorf("gcs: invalid chunk_size: %w", err)
		}
		opts = append(opts, WithChunkSize(n))
	}
	return New(ctx, uri.Host, strings.Trim(uri.Path, "/"), opts...)
}
func init() { filestorage.Register("gs", driver{}) }

func New(ctx context.Context, bucket, prefix string, opts ...Option) (*Store, error) {
	if bucket == "" {
		return nil, fmt.Errorf("gcs: missing bucket")
	}
	if prefix != "" {
		if err := filestorage.ValidateKey(prefix); err != nil {
			return nil, err
		}
	}
	cfg := &settings{}
	for _, opt := range opts {
		opt(cfg)
	}
	if cfg.chunkSize < 0 || cfg.chunkSize > 0 && cfg.chunkSize%googleapi.MinUploadChunkSize != 0 {
		return nil, fmt.Errorf("gcs: chunk size must be a multiple of %d", googleapi.MinUploadChunkSize)
	}
	client, err := storage.NewClient(ctx, cfg.clientOptions...)
	if err != nil {
		return nil, err
	}
	return &Store{client: client, bucket: client.Bucket(bucket), prefix: prefix, chunkSize: cfg.chunkSize}, nil
}
func (s *Store) key(key string) (string, error) {
	if err := filestorage.ValidateKey(key); err != nil {
		return "", err
	}
	if s.prefix == "" {
		return key, nil
	}
	return path.Join(s.prefix, key), nil
}
func (s *Store) NewWriter(ctx context.Context, key string) (filestorage.WriteCloser, error) {
	fullKey, err := s.key(key)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	wctx, cancel := context.WithCancel(ctx)
	writer := s.bucket.Object(fullKey).If(storage.Conditions{DoesNotExist: true}).NewWriter(wctx)
	if s.chunkSize > 0 {
		writer.ChunkSize = s.chunkSize
	}
	return &writeCloser{writer: writer, cancel: cancel}, nil
}

type writeCloser struct {
	mu     sync.Mutex
	writer *storage.Writer
	cancel context.CancelFunc
	done   bool
	err    error
}

func (w *writeCloser) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return 0, io.ErrClosedPipe
	}
	return w.writer.Write(p)
}
func (w *writeCloser) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return w.err
	}
	w.done = true
	err := w.writer.Close()
	w.cancel()
	var apiErr *googleapi.Error
	if errors.As(err, &apiErr) && apiErr.Code == 412 {
		err = filestorage.ErrAlreadyExists
	}
	w.err = err
	return err
}
func (w *writeCloser) Abort() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return nil
	}
	w.done = true
	w.cancel()
	_ = w.writer.Close()
	return nil
}
func (s *Store) NewReader(ctx context.Context, key string) (io.ReadCloser, error) {
	fullKey, err := s.key(key)
	if err != nil {
		return nil, err
	}
	reader, err := s.bucket.Object(fullKey).NewReader(ctx)
	if errors.Is(err, storage.ErrObjectNotExist) {
		return nil, filestorage.ErrNotFound
	}
	return reader, err
}
func (s *Store) Delete(ctx context.Context, key string) error {
	fullKey, err := s.key(key)
	if err != nil {
		return err
	}
	err = s.bucket.Object(fullKey).Delete(ctx)
	if errors.Is(err, storage.ErrObjectNotExist) {
		return nil
	}
	return err
}
func (s *Store) Close() error { return s.client.Close() }
