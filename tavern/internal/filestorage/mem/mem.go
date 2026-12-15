package mem

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/url"
	"sync"

	"realm.pub/tavern/internal/filestorage"
)

type Store struct {
	mu    sync.RWMutex
	files map[string][]byte
}

func New() *Store { return &Store{files: make(map[string][]byte)} }

type driver struct{}

func (driver) Open(_ context.Context, uri *url.URL) (filestorage.Store, error) {
	if uri.Host != "" || uri.Path != "" || uri.RawQuery != "" {
		return nil, fmt.Errorf("mem: invalid storage URI %q", uri)
	}
	return New(), nil
}
func init() { filestorage.Register("mem", driver{}) }

func (s *Store) NewWriter(ctx context.Context, key string) (filestorage.WriteCloser, error) {
	if err := filestorage.ValidateKey(key); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	_, exists := s.files[key]
	s.mu.RUnlock()
	if exists {
		return nil, filestorage.ErrAlreadyExists
	}
	return &writer{store: s, ctx: ctx, key: key}, nil
}

type writer struct {
	mu    sync.Mutex
	store *Store
	ctx   context.Context
	key   string
	buf   bytes.Buffer
	done  bool
	err   error
}

func (w *writer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return 0, io.ErrClosedPipe
	}
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	return w.buf.Write(p)
}
func (w *writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return w.err
	}
	w.done = true
	if err := w.ctx.Err(); err != nil {
		w.err = err
		return err
	}
	w.store.mu.Lock()
	defer w.store.mu.Unlock()
	if _, exists := w.store.files[w.key]; exists {
		w.err = filestorage.ErrAlreadyExists
		return w.err
	}
	w.store.files[w.key] = bytes.Clone(w.buf.Bytes())
	return nil
}
func (w *writer) Abort() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return nil
	}
	w.done = true
	w.err = io.ErrClosedPipe
	w.buf.Reset()
	return nil
}
func (s *Store) NewReader(ctx context.Context, key string) (io.ReadCloser, error) {
	if err := filestorage.ValidateKey(key); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	data, exists := s.files[key]
	s.mu.RUnlock()
	if !exists {
		return nil, filestorage.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}
func (s *Store) Delete(ctx context.Context, key string) error {
	if err := filestorage.ValidateKey(key); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.files, key)
	return nil
}
func (s *Store) Close() error { return nil }
