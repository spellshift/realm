package executor

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/client"
	"github.com/docker/docker/pkg/stdcopy"
	"github.com/google/uuid"
	"realm.pub"
	"realm.pub/tavern/internal/logging"
)

var dockerLog = logging.For("builder.docker")

const prewarmedTargetDirLabel = "realm.prewarmed-target-dir"

// DockerExecutor runs build tasks inside Docker containers.
// It pulls the specified image, creates a container using the build script
// as the entrypoint, and streams stdout/stderr over the provided channels.
type DockerExecutor struct {
	client client.APIClient
}

// NewDockerExecutor creates a DockerExecutor using the provided Docker API client.
func NewDockerExecutor(cli client.APIClient) *DockerExecutor {
	return &DockerExecutor{client: cli}
}

// NewDockerExecutorFromEnv creates a DockerExecutor using the default
// Docker client configuration from environment variables.
func NewDockerExecutorFromEnv(ctx context.Context) (*DockerExecutor, error) {
	cli, err := client.NewClientWithOpts(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		return nil, fmt.Errorf("failed to create docker client: %w", err)
	}
	return &DockerExecutor{client: cli}, nil
}

// Build pulls the build image, starts a container with the build script as
// the shell entrypoint, and streams output/error lines over the channels.
// After the container exits successfully, if spec.ArtifactPath is set, the
// artifact is copied from the stopped container before removal.
func (d *DockerExecutor) Build(ctx context.Context, spec BuildSpec, outputCh chan<- string, errorCh chan<- string) (*BuildResult, error) {
	defer close(outputCh)
	defer close(errorCh)

	dockerLog.InfoContext(ctx, "pulling docker image", "image", spec.BuildImage, "task_id", spec.TaskID)

	pullReader, err := d.client.ImagePull(ctx, spec.BuildImage, image.PullOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to pull image %q: %w", spec.BuildImage, err)
	}
	// Drain and close the pull output to ensure the image is fully downloaded.
	if _, err := io.Copy(io.Discard, pullReader); err != nil {
		pullReader.Close()
		return nil, fmt.Errorf("error reading image pull output: %w", err)
	}
	pullReader.Close()
	imageInfo, inspectErr := d.client.ImageInspect(ctx, spec.BuildImage)
	if inspectErr != nil {
		dockerLog.WarnContext(ctx, "failed to inspect build image, using host cache", "image", spec.BuildImage, "error", inspectErr)
	}

	// Prepare the local tmp dir with /scripts and /tomes.
	tmpDir, err := prepareMountDir(spec)
	if err != nil {
		if tmpDir != "" {
			os.RemoveAll(tmpDir)
		}
		return nil, fmt.Errorf("failed to prepare mount dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	// Stage the embedded agent source inside tmpDir so it lands at
	// /mnt/realm-src ($REALM_SOURCE_DIR) without colliding with legacy or
	// custom profiles that git clone into /tmp/realm-build/realm.
	if err := realm.ExtractAgentSource(filepath.Join(tmpDir, "realm-src")); err != nil {
		return nil, fmt.Errorf("failed to extract agent source: %w", err)
	}

	uncachedSpec := spec
	var (
		labels map[string]string
		arch   string
	)
	if inspectErr == nil {
		arch = imageInfo.Architecture
		if imageInfo.Config != nil {
			labels = imageInfo.Config.Labels
		}
	}
	hostConfig, cacheEnv, cachedSpec, cacheErr := prepareBuildCacheForImage(spec, labels, arch)
	if cacheErr != nil {
		dockerLog.WarnContext(ctx, "failed to prepare build cache directory, building without cache",
			"task_id", spec.TaskID, "cache_dir", spec.CacheDir, "error", cacheErr)
	} else {
		spec = cachedSpec
	}

	dockerLog.DebugContext(ctx, "creating container", "image", spec.BuildImage, "task_id", spec.TaskID)

	// The container entrypoint runs all scripts in /mnt/scripts in order.
	entrypoint := strings.Join([]string{
		"set -e",
		"for s in $(ls /mnt/scripts/*.sh 2>/dev/null | sort); do echo \"==> Running $s\"; . \"$s\"; done",
	}, " && ")

	containerConfig := &container.Config{
		Image:      spec.BuildImage,
		Entrypoint: []string{"/bin/sh", "-c", entrypoint},
		Env: append(append(slices.Clone(spec.Env),
			"REALM_WORKSPACE_DIR=/mnt",
			"REALM_TOMES_DIR=/mnt/tomes",
			"REALM_SOURCE_DIR=/mnt/realm-src",
		), cacheEnv...),
	}
	resp, err := d.client.ContainerCreate(ctx, containerConfig, hostConfig, nil, nil, "")
	if err != nil && hostConfig != nil && ctx.Err() == nil {
		dockerLog.WarnContext(ctx, "failed to mount build cache, retrying without cache",
			"task_id", spec.TaskID, "cache_dir", spec.CacheDir, "error", err)
		spec = uncachedSpec
		containerConfig.Env = append(slices.Clone(spec.Env),
			"REALM_WORKSPACE_DIR=/mnt",
			"REALM_TOMES_DIR=/mnt/tomes",
			"REALM_SOURCE_DIR=/mnt/realm-src",
		)
		resp, err = d.client.ContainerCreate(ctx, containerConfig, nil, nil, nil, "")
	}
	if err != nil {
		return nil, fmt.Errorf("failed to create container: %w", err)
	}
	containerID := resp.ID

	// Ensure the container is removed when we're done.
	defer func() {
		removeErr := d.client.ContainerRemove(context.Background(), containerID, container.RemoveOptions{Force: true})
		if removeErr != nil {
			dockerLog.WarnContext(ctx, "failed to remove container", "container_id", containerID, "error", removeErr)
		}
	}()

	// Copy the prepared tmp dir contents (/scripts, /tomes, /realm-src) into /mnt inside the container.
	if err := d.copyDirToContainer(ctx, containerID, tmpDir, "/mnt"); err != nil {
		return nil, fmt.Errorf("failed to copy build dir to container: %w", err)
	}

	if err := d.client.ContainerStart(ctx, containerID, container.StartOptions{}); err != nil {
		return nil, fmt.Errorf("failed to start container: %w", err)
	}

	dockerLog.InfoContext(ctx, "container started", "container_id", containerID, "task_id", spec.TaskID)

	// Attach to container logs to stream stdout and stderr.
	logReader, err := d.client.ContainerLogs(ctx, containerID, container.LogsOptions{
		ShowStdout: true,
		ShowStderr: true,
		Follow:     true,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to attach to container logs: %w", err)
	}
	defer logReader.Close()

	// Docker multiplexes stdout/stderr into a single stream with headers.
	// stdcopy.StdCopy demultiplexes them.
	stdoutPR, stdoutPW := io.Pipe()
	stderrPR, stderrPW := io.Pipe()

	go func() {
		_, err := stdcopy.StdCopy(stdoutPW, stderrPW, logReader)
		stdoutPW.CloseWithError(err)
		stderrPW.CloseWithError(err)
	}()

	// Stream stderr lines over errorCh in a background goroutine.
	done := make(chan struct{})
	go func() {
		defer close(done)
		streamBuildLines(ctx, dockerLog, stderrPR, errorCh)
	}()

	streamBuildLines(ctx, dockerLog, stdoutPR, outputCh)

	// Wait for stderr goroutine to finish.
	<-done

	// Wait for the container to exit and check its status.
	statusCh, errCh := d.client.ContainerWait(ctx, containerID, container.WaitConditionNotRunning)
	var exitCode int64
	select {
	case err := <-errCh:
		if err != nil {
			return nil, fmt.Errorf("error waiting for container: %w", err)
		}
	case result := <-statusCh:
		exitCode = result.StatusCode
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	// Extract artifact from the stopped container (before deferred removal).
	buildResult := BuildResult{ExitCode: exitCode}

	if exitCode != ExpectedExitCode {
		return &buildResult, fmt.Errorf("container exited with status %d", exitCode)
	}

	if spec.ArtifactPath == "" {
		return &buildResult, nil
	}

	data, name, extractErr := d.extractArtifact(ctx, containerID, spec.ArtifactPath)
	if extractErr != nil {
		// Build already reported ExpectedExitCode, so without a distinct
		// error the task would otherwise show as a successful build with no
		// artifact. Surface it through the existing build-error stream
		// (client.go sets StreamBuildTaskOutputRequest.Error from this
		// return value) so it's indistinguishable from any other failure.
		dockerLog.WarnContext(ctx, "artifact extraction failed",
			"task_id", spec.TaskID, "path", spec.ArtifactPath, "error", extractErr)
		return &buildResult, fmt.Errorf("artifact extraction failed: %w", extractErr)
	}

	buildResult.Artifact = data
	buildResult.ArtifactName = name
	dockerLog.InfoContext(ctx, "artifact extracted",
		"task_id", spec.TaskID, "name", name, "size", len(data))

	return &buildResult, nil
}

// tarDirectory archives localDir's contents into a tar buffer with widened
// permissions (0o777 for directories, at least 0o666 for files) and normalized
// slash paths so non-root build container users (e.g. vscode in
// spellshift/devcontainer) can read and modify staged files regardless of the
// host process UID.
func tarDirectory(localDir string) (*bytes.Buffer, error) {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)

	baseDir := filepath.Clean(localDir)
	err := filepath.Walk(baseDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		relPath, err := filepath.Rel(baseDir, path)
		if err != nil {
			return err
		}
		if relPath == "." {
			return nil
		}

		header, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		header.Name = filepath.ToSlash(relPath)
		header.Uid = 0
		header.Gid = 0
		header.Uname = ""
		header.Gname = ""
		if info.IsDir() {
			header.Mode = 0o777
		} else {
			header.Mode = (header.Mode & 0o777) | 0o666
		}

		if err := tw.WriteHeader(header); err != nil {
			return err
		}

		if info.IsDir() {
			return nil
		}

		f, err := os.Open(path)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(tw, f)
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
	if err != nil {
		return nil, fmt.Errorf("walking local dir %q: %w", localDir, err)
	}

	if err := tw.Close(); err != nil {
		return nil, fmt.Errorf("closing tar writer: %w", err)
	}

	return &buf, nil
}

// copyDirToContainer creates a tar archive from a local directory and copies
// it into the container at the specified path. The directory contents are placed
// directly under destPath (i.e. the top-level dir itself is not nested).
func (d *DockerExecutor) copyDirToContainer(ctx context.Context, containerID, localDir, destPath string) error {
	buf, err := tarDirectory(localDir)
	if err != nil {
		return err
	}

	return d.client.CopyToContainer(ctx, containerID, destPath, buf, container.CopyToContainerOptions{})
}

// extractArtifact copies a file from a stopped container using the Docker API.
// CopyFromContainer returns a tar archive; this method extracts the first
// regular file from that archive and returns its contents and basename.
func (d *DockerExecutor) extractArtifact(ctx context.Context, containerID, path string) ([]byte, string, error) {
	tarReader, _, err := d.client.CopyFromContainer(ctx, containerID, path)
	if err != nil {
		return nil, "", fmt.Errorf("CopyFromContainer %q: %w", path, err)
	}
	defer tarReader.Close()

	tr := tar.NewReader(tarReader)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, "", fmt.Errorf("reading tar entry: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			return nil, "", fmt.Errorf("reading artifact data: %w", err)
		}
		if len(data) == 0 {
			// Asset content must be non-empty server-side, and the upload
			// RPC can't even open its stream for a zero-byte payload (it has
			// no chunk to carry the initial task/name metadata). Fail here
			// with a clear reason instead of letting the upload fail later
			// with a confusing "no messages received" error.
			return nil, "", fmt.Errorf("artifact file %q is empty", path)
		}
		return data, filepath.Base(hdr.Name), nil
	}

	return nil, "", fmt.Errorf("no regular file found at %q", path)
}

// prepareBuildCacheForImage prefers an image-native Cargo target cache.
// It checks realm.prewarmed-target-dir.<arch> first (allowing multi-arch images
// to mark architectures without a pre-compiled cache as "noop"), then falls back
// to realm.prewarmed-target-dir for single-arch custom images.
func prepareBuildCacheForImage(spec BuildSpec, labels map[string]string, arch string) (*container.HostConfig, []string, BuildSpec, error) {
	dir := ""
	if arch != "" {
		if val, ok := labels[prewarmedTargetDirLabel+"."+arch]; ok {
			dir = val
		} else {
			dir = labels[prewarmedTargetDirLabel]
		}
	} else {
		dir = labels[prewarmedTargetDirLabel]
	}
	dir = strings.TrimSpace(dir)
	if dir != "" && path.IsAbs(dir) {
		return nil, []string{"CARGO_TARGET_DIR=" + dir}, cachedArtifactSpec(spec, dir), nil
	}
	return prepareBuildCache(spec)
}

// prepareBuildCache returns the optional host mount and Cargo settings.
func prepareBuildCache(spec BuildSpec) (*container.HostConfig, []string, BuildSpec, error) {
	if spec.CacheDir == "" {
		return nil, nil, spec, nil
	}
	cachePath := spec.CachePath
	if cachePath == "" {
		cachePath = DefaultCachePath
	}
	key := cacheKeyFor(spec)
	if err := prepareCacheDir(spec.CacheDir, key); err != nil {
		return nil, nil, spec, err
	}
	cargoTargetDir := path.Join(cachePath, "target", key)
	hostConfig := &container.HostConfig{Mounts: []mount.Mount{{
		Type: mount.TypeBind, Source: spec.CacheDir, Target: cachePath,
	}}}
	cacheEnv := []string{
		"REALM_CACHE_DIR=" + cachePath,
		"CARGO_HOME=" + path.Join(cachePath, "cargo"),
		"CARGO_TARGET_DIR=" + cargoTargetDir,
	}
	return hostConfig, cacheEnv, cachedArtifactSpec(spec, cargoTargetDir), nil
}

// prepareCacheDir creates writable cache paths on the host.
func prepareCacheDir(cacheDir, key string) error {
	if !filepath.IsAbs(cacheDir) {
		return fmt.Errorf("cache directory must be absolute: %q", cacheDir)
	}
	for _, dir := range []string{
		cacheDir,
		filepath.Join(cacheDir, "cargo"),
		filepath.Join(cacheDir, "target"),
		filepath.Join(cacheDir, "target", key),
	} {
		if err := os.MkdirAll(dir, 0o777); err != nil {
			return fmt.Errorf("creating %q: %w", dir, err)
		}
		if err := os.Chmod(dir, 0o777); err != nil {
			return fmt.Errorf("setting permissions on %q: %w", dir, err)
		}
	}
	return nil
}

// remapArtifactPath moves default artifact paths into CARGO_TARGET_DIR.
// Custom paths stay unchanged.
func remapArtifactPath(artifactPath, cargoTargetDir string) string {
	const defaultTarget = "/tmp/realm-build/realm/implants/target/"
	if strings.HasPrefix(artifactPath, defaultTarget) {
		return path.Join(cargoTargetDir, strings.TrimPrefix(artifactPath, defaultTarget))
	}
	// Tasks created before the recipe directory became stable still carry a
	// UUID suffix in their saved artifact path.
	const legacyPrefix = "/tmp/realm-build-"
	if rest, ok := strings.CutPrefix(artifactPath, legacyPrefix); ok {
		id, suffix, found := strings.Cut(rest, "/realm/implants/target/")
		if found {
			if _, err := uuid.Parse(id); err == nil {
				return path.Join(cargoTargetDir, suffix)
			}
		}
	}
	return artifactPath
}

func cachedArtifactSpec(spec BuildSpec, cargoTargetDir string) BuildSpec {
	artifactPath := remapArtifactPath(spec.ArtifactPath, cargoTargetDir)
	if artifactPath == spec.ArtifactPath {
		return spec
	}
	spec.ArtifactPath = artifactPath
	spec.Env = slices.Clone(spec.Env)
	for i, env := range spec.Env {
		if strings.HasPrefix(env, "ARTIFACT_PATH=") {
			spec.Env[i] = "ARTIFACT_PATH=" + artifactPath
			break
		}
	}
	return spec
}

// cacheKeyFor separates images and target platforms.
// Cargo handles recipe differences and concurrent builds within each directory.
func cacheKeyFor(spec BuildSpec) string {
	h := sha256.New()
	for _, s := range []string{spec.BuildImage, spec.TargetOS} {
		_, _ = h.Write([]byte(s))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}
