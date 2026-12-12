package builder

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"fmt"
	"io"

	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/filestorage"
)

// PackageTomeEntity packages an already loaded tome's eldritch script and assets
// into a tar.gz archive. Asset names are preserved as-is (including directory
// structure like "example/linux/test-file"). The eldritch script is stored as
// "main.eldritch" in the archive root.
func PackageTomeEntity(ctx context.Context, t *ent.Tome, store filestorage.Store) ([]byte, error) {
	assets, err := t.QueryAssets().Order(ent.Asc(asset.FieldID)).All(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to query assets for tome %d: %w", t.ID, err)
	}
	if len(assets) > 0 && store == nil {
		return nil, fmt.Errorf("file storage is not configured")
	}

	buf := &bytes.Buffer{}
	gw := gzip.NewWriter(buf)
	tw := tar.NewWriter(gw)

	// Add the eldritch script as main.eldritch.
	if t.Eldritch != "" {
		hdr := &tar.Header{
			Name: "main.eldritch",
			Mode: 0644,
			Size: int64(len(t.Eldritch)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return nil, fmt.Errorf("failed to write eldritch header for tome %d: %w", t.ID, err)
		}
		if _, err := tw.Write([]byte(t.Eldritch)); err != nil {
			return nil, fmt.Errorf("failed to write eldritch content for tome %d: %w", t.ID, err)
		}
	}

	// Add each asset, preserving its server-side name.
	for _, a := range assets {
		if err := writeAssetToTar(ctx, tw, store, t.ID, a); err != nil {
			return nil, err
		}
	}

	if err := tw.Close(); err != nil {
		return nil, fmt.Errorf("failed to close tar writer for tome %d: %w", t.ID, err)
	}
	if err := gw.Close(); err != nil {
		return nil, fmt.Errorf("failed to close gzip writer for tome %d: %w", t.ID, err)
	}

	return buf.Bytes(), nil
}

func writeAssetToTar(ctx context.Context, tw *tar.Writer, store filestorage.Store, tomeID int, a *ent.Asset) error {
	rc, err := store.NewReader(ctx, a.StorageKey)
	if err != nil {
		return fmt.Errorf("failed to open asset %q for tome %d: %w", a.Name, tomeID, err)
	}
	defer rc.Close()

	hdr := &tar.Header{
		Name: a.Name,
		Mode: 0644,
		Size: int64(a.Size),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return fmt.Errorf("failed to write asset header %q for tome %d: %w", a.Name, tomeID, err)
	}
	written, err := io.Copy(tw, rc)
	if err != nil {
		return fmt.Errorf("failed to write asset content %q for tome %d: %w", a.Name, tomeID, err)
	}
	if written != int64(a.Size) {
		return fmt.Errorf("asset %q for tome %d truncated in storage: read %d bytes, expected %d", a.Name, tomeID, written, a.Size)
	}
	return nil
}
