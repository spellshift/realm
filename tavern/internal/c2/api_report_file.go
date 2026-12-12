package c2

import (
	"context"
	"crypto/sha1"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/hostfile"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

const maxPreviewSize = 100 * 1024

type utf8Stream struct {
	tail  [4]byte
	n     int
	valid bool
}

func (v *utf8Stream) Add(p []byte) {
	if !v.valid {
		return
	}
	if v.n != 0 {
		needed := 4 - v.n
		if needed > len(p) {
			needed = len(p)
		}
		copy(v.tail[v.n:], p[:needed])
		v.n += needed
		p = p[needed:]
		for i := 0; i < v.n; {
			if !utf8.FullRune(v.tail[i:v.n]) {
				copy(v.tail[:], v.tail[i:v.n])
				v.n -= i
				break
			}
			r, size := utf8.DecodeRune(v.tail[i:v.n])
			if r == utf8.RuneError && size == 1 {
				v.valid = false
				return
			}
			i += size
			if i == v.n {
				v.n = 0
			}
		}
		if v.n != 0 && len(p) == 0 {
			return
		}
	}
	for len(p) > 0 {
		if !utf8.FullRune(p) {
			v.n = copy(v.tail[:], p)
			return
		}
		r, size := utf8.DecodeRune(p)
		if r == utf8.RuneError && size == 1 {
			v.valid = false
			return
		}
		p = p[size:]
	}
}

func (srv *Server) ReportFile(stream c2pb.C2_ReportFileServer) error {
	if srv.fileStore == nil {
		return status.Error(codes.Internal, "file storage is not configured")
	}
	ctx, _ := enrichC2Context(stream.Context())
	var taskID, shellTaskID int64
	var jwtToken, path, owner, group, permissions string
	var kind c2pb.ReportFileKind
	var initial []byte
	var spool *os.File
	defer func() {
		if spool != nil {
			name := spool.Name()
			_ = spool.Close()
			_ = os.Remove(name)
		}
	}()
	saveInitial := func(p []byte) error {
		if len(p) == 0 {
			return nil
		}
		if initial == nil && spool == nil {
			initial = p
			return nil
		}
		if spool == nil {
			var err error
			spool, err = os.CreateTemp("", "realm-report-file-*")
			if err != nil {
				return err
			}
			if _, err = spool.Write(initial); err != nil {
				return err
			}
			initial = nil
		}
		n, err := spool.Write(p)
		if err == nil && n != len(p) {
			return io.ErrShortWrite
		}
		return err
	}
	for (taskID == 0 && shellTaskID == 0) || path == "" {
		req, err := stream.Recv()
		if err == io.EOF {
			return status.Error(codes.InvalidArgument, "must provide valid task id or shell task id and path")
		}
		if err != nil {
			return status.Errorf(codes.Internal, "failed to receive report_file request: %v", err)
		}
		if kind == c2pb.ReportFileKind_REPORT_FILE_KIND_UNSPECIFIED {
			kind = req.GetKind()
		}
		if taskID == 0 && shellTaskID == 0 {
			if tc := req.GetTaskContext(); tc != nil {
				taskID = tc.TaskId
				jwtToken = tc.Jwt
			} else if stc := req.GetShellTaskContext(); stc != nil {
				shellTaskID = stc.ShellTaskId
				jwtToken = stc.Jwt
			}
		}
		if req.Chunk != nil {
			if path == "" && req.Chunk.Metadata != nil {
				path = req.Chunk.Metadata.GetPath()
				owner = req.Chunk.Metadata.GetOwner()
				group = req.Chunk.Metadata.GetGroup()
				permissions = req.Chunk.Metadata.GetPermissions()
			}
			if err := saveInitial(req.Chunk.Chunk); err != nil {
				return status.Errorf(codes.Internal, "failed to spool initial file chunks: %v", err)
			}
		}
	}
	ctx, beaconID, err := srv.ValidateJWTContext(ctx, jwtToken)
	if err != nil {
		return err
	}
	var host *ent.Host
	var task *ent.Task
	var shellTask *ent.ShellTask

	if taskID != 0 {
		t, err := srv.loadTaskForBeacon(ctx, int(taskID), beaconID)
		if ent.IsNotFound(err) {
			return status.Errorf(codes.NotFound, "failed to find related task")
		}
		if err != nil {
			return status.Errorf(codes.Internal, "failed to load task: %v", err)
		}
		task = t
		h, err := t.QueryBeacon().QueryHost().Only(ctx)
		if err != nil {
			return status.Errorf(codes.Internal, "failed to load host from task: %v", err)
		}
		host = h
	} else {
		st, err := srv.loadShellTaskForBeacon(ctx, int(shellTaskID), beaconID)
		if ent.IsNotFound(err) {
			return status.Errorf(codes.NotFound, "failed to find related shell task")
		}
		if err != nil {
			return status.Errorf(codes.Internal, "failed to load shell task: %v", err)
		}
		shellTask = st
		h, err := st.QueryShell().QueryBeacon().QueryHost().Only(ctx)
		if err != nil {
			return status.Errorf(codes.Internal, "failed to load host from shell task: %v", err)
		}
		host = h
	}

	isScreenshot := kind == c2pb.ReportFileKind_REPORT_FILE_KIND_SCREENSHOT
	prefix := "hostfiles"
	if isScreenshot {
		prefix = "screenshots"
	}
	storageKey := filestorage.NewKey(prefix)
	writer, err := srv.fileStore.NewWriter(ctx, storageKey)
	if err != nil {
		return status.Errorf(codes.Internal, "failed to open file storage: %v", err)
	}
	digest := sha1.New()
	var totalBytes uint64
	preview := make([]byte, 0, maxPreviewSize)
	validator := utf8Stream{valid: true}
	write := func(p []byte) error {
		if len(p) == 0 {
			return nil
		}
		n, err := writer.Write(p)
		if err == nil && n != len(p) {
			err = io.ErrShortWrite
		}
		if err != nil {
			return err
		}
		digest.Write(p)
		totalBytes += uint64(len(p))
		if !isScreenshot {
			validator.Add(p)
			if len(preview) < maxPreviewSize {
				preview = append(preview, p[:min(len(p), maxPreviewSize-len(preview))]...)
			}
		}
		return nil
	}
	if spool != nil {
		if _, err := spool.Seek(0, io.SeekStart); err != nil {
			writer.Abort()
			return status.Errorf(codes.Internal, "failed to replay initial file chunks: %v", err)
		}
		buf := make([]byte, 64*1024)
		for {
			n, readErr := spool.Read(buf)
			if n > 0 {
				if err := write(buf[:n]); err != nil {
					writer.Abort()
					return status.Errorf(codes.Internal, "failed to write file: %v", err)
				}
			}
			if readErr == io.EOF {
				break
			}
			if readErr != nil {
				writer.Abort()
				return status.Errorf(codes.Internal, "failed to replay initial file chunks: %v", readErr)
			}
		}
	} else if err := write(initial); err != nil {
		writer.Abort()
		return status.Errorf(codes.Internal, "failed to write file: %v", err)
	}
	for {
		req, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			writer.Abort()
			return status.Errorf(codes.Internal, "failed to receive report_file request: %v", err)
		}
		if req.Chunk != nil {
			if err := write(req.Chunk.Chunk); err != nil {
				writer.Abort()
				return status.Errorf(codes.Internal, "failed to write file: %v", err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		writer.Abort()
		return status.Errorf(codes.Internal, "failed to finish file: %v", err)
	}
	cleanup := func() {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = srv.fileStore.Delete(cleanupCtx, storageKey)
	}
	finalHash := ""
	if totalBytes > 0 {
		finalHash = fmt.Sprintf("%x", digest.Sum(nil))
	}
	var thumbnail []byte
	if isScreenshot && totalBytes > 0 {
		thumbnail, _ = generateScreenshotThumbnailFromStore(ctx, srv.fileStore, storageKey)
	}
	persist := func() error {
		tx, err := srv.graph.Tx(ctx)
		if err != nil {
			return fmt.Errorf("failed to initialize transaction: %w", err)
		}
		committed := false
		defer func() {
			if !committed {
				_ = tx.Rollback()
			}
		}()
		client := tx.Client()
		if isScreenshot {
			builder := client.Screenshot.Create().SetHostID(host.ID).SetName(path).SetStorageKey(storageKey).SetSize(totalBytes).SetHash(finalHash)
			if len(thumbnail) > 0 {
				builder.SetThumbnail(thumbnail)
			}
			if task != nil {
				builder.SetTaskID(task.ID)
			}
			if shellTask != nil {
				builder.SetShellTaskID(shellTask.ID)
			}
			if _, err := builder.Save(ctx); err != nil {
				return fmt.Errorf("failed to create screenshot: %w", err)
			}
		} else {
			txHost, err := client.Host.Get(ctx, host.ID)
			if err != nil {
				return err
			}
			existingFiles, err := txHost.QueryFiles().Where(hostfile.Path(path)).All(ctx)
			if err != nil {
				return err
			}
			builder := client.HostFile.Create().SetHostID(host.ID).SetPath(path).SetOwner(owner).SetGroup(group).SetPermissions(permissions).SetStorageKey(storageKey).SetSize(totalBytes).SetHash(finalHash)
			if totalBytes > 0 && validator.valid && validator.n == 0 {
				builder.SetPreviewType(hostfile.PreviewTypeTEXT).SetPreview(preview)
			} else {
				builder.SetPreviewType(hostfile.PreviewTypeNONE)
			}
			if task != nil {
				builder.SetTaskID(task.ID)
			}
			if shellTask != nil {
				builder.SetShellTaskID(shellTask.ID)
			}
			f, err := builder.Save(ctx)
			if err != nil {
				return fmt.Errorf("failed to create host file: %w", err)
			}
			if _, err := client.Host.UpdateOneID(host.ID).AddFiles(f).RemoveFiles(existingFiles...).Save(ctx); err != nil {
				return err
			}
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("failed to commit transaction: %w", err)
		}
		committed = true
		return nil
	}
	var persistErr error
	for attempt := 0; attempt < 5; attempt++ {
		persistErr = persist()
		if persistErr == nil {
			break
		}
		if !strings.Contains(persistErr.Error(), "database is locked") || attempt == 4 {
			break
		}
		select {
		case <-ctx.Done():
			break
		case <-time.After(time.Duration(attempt+1) * 20 * time.Millisecond):
		}
	}
	if persistErr != nil {
		cleanup()
		return status.Errorf(codes.Internal, "failed to save reported file: %v", persistErr)
	}
	savedSize, savedHash := totalBytes, finalHash
	auditAttrs := []any{
		"host_id", host.ID,
		"beacon_id", beaconID,
		"path", path,
		"size", savedSize,
		"hash", savedHash,
		"kind", kind.String(),
	}
	if task != nil {
		auditAttrs = append(auditAttrs, "task_id", task.ID)
	}
	if shellTask != nil {
		auditAttrs = append(auditAttrs, "shell_task_id", shellTask.ID)
	}
	logging.Audit(ctx, "c2", "c2.file_reported", "beacon reported file", auditAttrs...)

	return stream.SendAndClose(&c2pb.ReportFileResponse{})
}
