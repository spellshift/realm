package local

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"realm.pub/tavern/internal/filestorage"
)

type Store struct{ root string }

type driver struct{}

func (driver) Open(_ context.Context, uri *url.URL) (filestorage.Store, error) {
	if uri.Host != "" || uri.RawQuery != "" || uri.Path == "" {
		return nil, fmt.Errorf("invalid file storage URI %q", uri)
	}
	return New(uri.Path)
}
func init() { filestorage.Register("file", driver{}) }

func New(rootDir string) (*Store, error) {
	if err := os.MkdirAll(rootDir, 0750); err != nil {
		return nil, err
	}
	root, err := filepath.EvalSymlinks(rootDir)
	if err != nil {
		return nil, err
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	return &Store{root: root}, nil
}
func (s *Store) path(key string, createParents bool) (string, error) {
	if err := filestorage.ValidateKey(key); err != nil {
		return "", err
	}
	dest := filepath.Join(s.root, filepath.FromSlash(key))
	rel, err := filepath.Rel(s.root, dest)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", filestorage.ErrInvalidKey
	}
	parent := filepath.Dir(dest)
	if createParents {
		ancestor := parent
		for {
			resolved, err := filepath.EvalSymlinks(ancestor)
			if err == nil {
				if !s.withinRoot(resolved, true) {
					return "", filestorage.ErrInvalidKey
				}
				break
			}
			if !errors.Is(err, os.ErrNotExist) {
				return "", err
			}
			if ancestor == s.root {
				return "", err
			}
			ancestor = filepath.Dir(ancestor)
		}
		if err := os.MkdirAll(parent, 0750); err != nil {
			return "", err
		}
	}
	resolved, err := filepath.EvalSymlinks(parent)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && !createParents {
			return dest, nil
		}
		return "", err
	}
	if !s.withinRoot(resolved, true) {
		return "", filestorage.ErrInvalidKey
	}
	if target, err := filepath.EvalSymlinks(dest); err == nil {
		if !s.withinRoot(target, false) {
			return "", filestorage.ErrInvalidKey
		}
	}
	return dest, nil
}

func (s *Store) withinRoot(target string, allowRoot bool) bool {
	rel, err := filepath.Rel(s.root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return false
	}
	return allowRoot || rel != "."
}
func (s *Store) NewWriter(ctx context.Context, key string) (filestorage.WriteCloser, error) {
	if err := filestorage.ValidateKey(key); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dest, err := s.path(key, true)
	if err != nil {
		return nil, err
	}
	if _, err := os.Lstat(dest); err == nil {
		return nil, filestorage.ErrAlreadyExists
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dest), ".tmp-*")
	if err != nil {
		return nil, err
	}
	return &writer{ctx: ctx, file: tmp, tmp: tmp.Name(), dest: dest}, nil
}

type writer struct {
	mu        sync.Mutex
	ctx       context.Context
	file      *os.File
	tmp, dest string
	done      bool
	err       error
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
	return w.file.Write(p)
}
func (w *writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return w.err
	}
	w.done = true
	defer os.Remove(w.tmp)
	if err := w.ctx.Err(); err != nil {
		_ = w.file.Close()
		w.err = err
		return err
	}
	if err := w.file.Close(); err != nil {
		w.err = err
		return err
	}
	err := os.Link(w.tmp, w.dest)
	if errors.Is(err, os.ErrExist) {
		w.err = filestorage.ErrAlreadyExists
		return w.err
	}
	if errors.Is(err, syscall.ENOTSUP) || errors.Is(err, syscall.EOPNOTSUPP) || errors.Is(err, syscall.EPERM) {
		if _, statErr := os.Lstat(w.dest); statErr == nil {
			w.err = filestorage.ErrAlreadyExists
			return w.err
		} else if !errors.Is(statErr, os.ErrNotExist) {
			w.err = statErr
			return w.err
		}
		err = os.Rename(w.tmp, w.dest)
	}
	w.err = err
	return err
}
func (w *writer) Abort() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.done {
		return nil
	}
	w.done = true
	w.err = io.ErrClosedPipe
	err := w.file.Close()
	if removeErr := os.Remove(w.tmp); err == nil && !errors.Is(removeErr, os.ErrNotExist) {
		err = removeErr
	}
	return err
}
func (s *Store) NewReader(ctx context.Context, key string) (io.ReadCloser, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dest, err := s.path(key, false)
	if err != nil {
		if errors.Is(err, syscall.ENOTDIR) {
			return nil, filestorage.ErrNotFound
		}
		return nil, err
	}
	file, err := os.Open(dest)
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return nil, filestorage.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	if info.IsDir() {
		_ = file.Close()
		return nil, filestorage.ErrNotFound
	}
	return file, err
}
func (s *Store) Delete(ctx context.Context, key string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	dest, err := s.path(key, false)
	if err != nil {
		if errors.Is(err, syscall.ENOTDIR) {
			return nil
		}
		return err
	}
	info, err := os.Lstat(dest)
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() {
		return nil
	}
	err = os.Remove(dest)
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return nil
	}
	return err
}
func (s *Store) Close() error { return nil }
