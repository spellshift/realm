package filestorage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"path"
	"slices"
	"strings"
	"sync"

	"github.com/google/uuid"
)

var (
	ErrNotFound      = errors.New("file not found")
	ErrAlreadyExists = errors.New("file already exists")
	ErrInvalidKey    = errors.New("invalid file key")
)

type WriteCloser interface {
	io.WriteCloser
	Abort() error
}

type Store interface {
	NewWriter(context.Context, string) (WriteCloser, error)
	NewReader(context.Context, string) (io.ReadCloser, error)
	Delete(context.Context, string) error
	Close() error
}

type Driver interface {
	Open(context.Context, *url.URL) (Store, error)
}

var (
	mu      sync.RWMutex
	drivers = make(map[string]Driver)
)

func Register(name string, driver Driver) {
	mu.Lock()
	defer mu.Unlock()
	if driver == nil {
		panic("filestorage: Register driver is nil")
	}
	if _, exists := drivers[name]; exists {
		panic("filestorage: duplicate driver " + name)
	}
	drivers[name] = driver
}

func Drivers() []string {
	mu.RLock()
	defer mu.RUnlock()
	return slices.Sorted(maps.Keys(drivers))
}

func New(ctx context.Context, uri string) (Store, error) {
	parsed, err := url.Parse(uri)
	if err != nil {
		return nil, fmt.Errorf("filestorage: invalid uri %q: %w", uri, err)
	}
	if parsed.Scheme == "" {
		return nil, fmt.Errorf("filestorage: missing scheme in uri %q", uri)
	}
	if parsed.Fragment != "" {
		return nil, fmt.Errorf("filestorage: fragment in uri %q", uri)
	}
	mu.RLock()
	driver, ok := drivers[parsed.Scheme]
	mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("filestorage: unknown driver %q; registered drivers: %v", parsed.Scheme, Drivers())
	}
	return driver.Open(ctx, parsed)
}

func ValidateKey(key string) error {
	if key == "" || strings.HasPrefix(key, "/") || strings.HasSuffix(key, "/") || strings.ContainsAny(key, "\\\x00") || path.Clean(key) != key {
		return fmt.Errorf("%w: %q", ErrInvalidKey, key)
	}
	for _, part := range strings.Split(key, "/") {
		if part == "." || part == ".." {
			return fmt.Errorf("%w: %q", ErrInvalidKey, key)
		}
	}
	return nil
}

type Prefix string

const (
	PrefixAssets      Prefix = "assets"
	PrefixHostFiles   Prefix = "hostfiles"
	PrefixScreenshots Prefix = "screenshots"
)

func NewKey(prefix Prefix) string {
	return string(prefix) + "/" + uuid.NewString()
}
