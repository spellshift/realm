package tomes

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"time"

	"gopkg.in/yaml.v3"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/ent/tome"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

var log = logging.For("storage.tomes")

// ErrParamNameInvalid occurs when a parameter definition specifies an invalid parameter name.
// ErrParamTypeUnsupported occurs when a parameter definition specifies an unsupported parameter type.
var (
	ErrParamNameInvalid     = fmt.Errorf("invalid name in parameter definition")
	ErrParamTypeUnsupported = fmt.Errorf("unsupported type in parameter definition")
)

// ParamDefinition provides structured information for a tome to define a parameter.
type ParamDefinition struct {
	Name        string `yaml:"name" json:"name"`
	Label       string `yaml:"label" json:"label"`
	Type        string `yaml:"type" json:"type"`
	Placeholder string `yaml:"placeholder" json:"placeholder"`
}

// Validate the parameter definition, returning an error if an invalid definition has been defined.
func (paramDef ParamDefinition) Validate() error {
	if paramDef.Name == "" {
		return fmt.Errorf("%w: %q", ErrParamNameInvalid, paramDef.Name)
	}
	// TODO: Support Types
	// if paramDef.Type != "string" {
	// 	return fmt.Errorf("%w: %v is of type %v", ErrParamTypeUnsupported, paramDef.Name, paramDef.Type)
	// }
	return nil
}

// MetadataDefinition defines the contents that should be present in all tome metadata.yml files
type MetadataDefinition struct {
	Name         string `yaml:"name"`
	Description  string `yaml:"description"`
	Author       string `yaml:"author"`
	SupportModel string `yaml:"support_model"`
	Tactic       string `yaml:"tactic"`
	ParamDefs    []ParamDefinition
}

// Validate ensures the Tome metadata has been properly configured.
func (meta MetadataDefinition) Validate() error {
	if meta.Name == "" {
		return fmt.Errorf("must set 'name'")
	}
	if meta.Author == "" {
		return fmt.Errorf("must set 'author'")
	}
	if meta.Description == "" {
		return fmt.Errorf("must set 'description'")
	}
	if meta.Tactic == "" {
		return fmt.Errorf("must set 'tactic'")
	}
	for _, paramDef := range meta.ParamDefs {
		if err := paramDef.Validate(); err != nil {
			return fmt.Errorf("invalid parameter definition (%q): %w", meta.Name, err)
		}
	}
	return nil
}

// UploadTomes traverses the provided filesystem and creates tomes using the provided graph.
// Each directory at the root of the filesystem is a tome, and must contain the required
// "metadata.yml" and "main.eldritch" files. You may use the tomes.FileSystem to include the
// default tomes specified here. A tome that fails to load is rolled back and reported in the
// returned error, but does not prevent the remaining tomes from being loaded.
func UploadTomes(ctx context.Context, graph *ent.Client, fileSystem fs.ReadDirFS, store filestorage.Store) error {
	if store == nil {
		return fmt.Errorf("file storage is not configured")
	}

	entries, err := fileSystem.ReadDir(".")
	if err != nil {
		return fmt.Errorf("failed to read filesystem: %w", err)
	}

	uploadedCount := 0
	skippedCount := 0
	var tomeErrs []error

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}

		exists, err := graph.Tome.Query().
			Where(tome.Name(entry.Name())).
			Exist(ctx)
		if err != nil {
			return fmt.Errorf("failed to check if tome already exists: %w", err)
		}
		if exists {
			skippedCount++
			log.TraceContext(ctx, "skipping existing tome", "tome", entry.Name())
			continue
		}

		if err := uploadTome(ctx, graph, fileSystem, store, entry.Name()); err != nil {
			if errors.Is(err, errTomeExists) {
				skippedCount++
				log.TraceContext(ctx, "skipping existing tome", "tome", entry.Name())
				continue
			}
			// Skip this tome (already rolled back) but keep uploading the rest.
			tomeErrs = append(tomeErrs, err)
			continue
		}
		uploadedCount++
	}

	if uploadedCount > 0 {
		log.InfoContext(ctx, "uploaded embedded tomes", "uploaded", uploadedCount, "skipped", skippedCount)
	} else {
		log.DebugContext(ctx, "embedded tomes up to date", "skipped", skippedCount)
	}
	return errors.Join(tomeErrs...)
}

// errTomeExists is returned by uploadTome when a tome with the same metadata name already exists.
var errTomeExists = errors.New("tome already exists")

// uploadTome loads a single tome directory within its own transaction. On any failure the
// transaction is rolled back so that no partial rows (such as assets) are left behind.
func uploadTome(ctx context.Context, graph *ent.Client, fileSystem fs.ReadDirFS, store filestorage.Store, dirName string) (err error) {
	tx, err := graph.Tx(ctx)
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	var writtenKeys []string
	defer func() {
		if err != nil {
			deleteStoredKeys(ctx, store, writtenKeys)
			err = rollback(tx, err)
		}
	}()

	var metadata MetadataDefinition
	var eldritch string
	var tomeAssets []*ent.Asset
	// Other assets are stored only after the tome is known not to exist yet, so a duplicate writes nothing.
	var pendingAssets []struct {
		path    string
		content []byte
	}
	if err = fs.WalkDir(fileSystem, dirName, func(path string, d fs.DirEntry, err error) error {
		// Skip directories
		if d.IsDir() {
			return nil
		}

		// Parse Asset
		if err != nil {
			return fmt.Errorf("failed to parse tome: %w", err)
		}
		content, err := fs.ReadFile(fileSystem, path)
		if err != nil {
			return fmt.Errorf("failed to parse tome asset %q: %w", path, err)
		}

		// Parse metadata.yml
		if filepath.Base(path) == "metadata.yml" {
			if err := yaml.Unmarshal(content, &metadata); err != nil {
				return fmt.Errorf("failed to parse %q: %w", path, err)
			}
			// Validate Metadata
			if err := metadata.Validate(); err != nil {
				return fmt.Errorf("invalid tome metadata %q: %w", dirName, err)
			}
			return nil
		}

		// Parse main.eldritch
		if filepath.Base(path) == "main.eldritch" {
			eldritch = string(content)
			return nil
		}

		// Defer storing other assets until the duplicate check below has run
		pendingAssets = append(pendingAssets, struct {
			path    string
			content []byte
		}{path, content})
		return nil
	}); err != nil {
		return fmt.Errorf("failed to parse and upload tome %q: %w", dirName, err)
	}

	// Tomes are identified by metadata name, which may differ from the directory name
	exists, err := tx.Tome.Query().
		Where(tome.Name(metadata.Name)).
		Exist(ctx)
	if err != nil {
		return fmt.Errorf("failed to check if tome %q already exists: %w", metadata.Name, err)
	}
	if exists {
		return errTomeExists
	}

	// Upload other assets
	for _, pending := range pendingAssets {
		key, hashHex, err := writeAssetToStore(ctx, store, pending.content)
		if err != nil {
			return fmt.Errorf("failed to store tome asset %q: %w", pending.path, err)
		}
		writtenKeys = append(writtenKeys, key)

		a, err := tx.Asset.Create().
			SetName(pending.path).
			SetStorageKey(key).
			SetSize(len(pending.content)).
			SetHash(hashHex).
			SetStatus(asset.StatusFINISHED).
			Save(ctx)
		if err != nil {
			return fmt.Errorf("failed to upload tome asset %q: %w", pending.path, err)
		}
		log.TraceContext(ctx, "uploaded tome asset", "asset_name", pending.path, "size", len(pending.content))
		tomeAssets = append(tomeAssets, a)
	}

	// Marshal Params
	paramdefs, err := json.Marshal(metadata.ParamDefs)
	if err != nil {
		return fmt.Errorf("failed to parse param defs for %q: %w", metadata.Name, err)
	}

	// Create the tome
	if _, err = tx.Tome.Create().
		SetName(metadata.Name).
		SetDescription(metadata.Description).
		SetAuthor(metadata.Author).
		SetParamDefs(string(paramdefs)).
		SetSupportModel(tome.SupportModel(metadata.SupportModel)).
		SetTactic(tome.Tactic(metadata.Tactic)).
		SetEldritch(eldritch).
		AddAssets(tomeAssets...).
		Save(ctx); err != nil {
		return fmt.Errorf("failed to create tome %q: %w", metadata.Name, err)
	}

	if err = tx.Commit(); err != nil {
		return fmt.Errorf("failed to commit tome %q: %w", metadata.Name, err)
	}

	log.DebugContext(ctx, "uploaded embedded tome", "tome_name", metadata.Name, "assets", len(tomeAssets))
	return nil
}

func writeAssetToStore(ctx context.Context, store filestorage.Store, content []byte) (string, string, error) {
	key := filestorage.NewKey(filestorage.PrefixAssets)
	writer, err := store.NewWriter(ctx, key)
	if err != nil {
		return "", "", err
	}
	defer writer.Abort()
	if _, err := writer.Write(content); err != nil {
		return "", "", err
	}
	if err := writer.Close(); err != nil {
		return "", "", err
	}
	digest := sha1.Sum(content)
	return key, hex.EncodeToString(digest[:]), nil
}

func deleteStoredKeys(ctx context.Context, store filestorage.Store, keys []string) {
	if store == nil {
		return
	}
	for _, key := range keys {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		if err := store.Delete(cleanupCtx, key); err != nil {
			log.WarnContext(ctx, "failed to delete tome storage object", "storage_key", key, "error", err)
		}
		cancel()
	}
}

func rollback(tx *ent.Tx, err error) error {
	if rerr := tx.Rollback(); rerr != nil {
		err = fmt.Errorf("%w: %v", err, rerr)
	}
	return err
}
