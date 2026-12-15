package c2

import (
	"errors"
	"fmt"
	"io"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/asset"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/logging"
)

func (srv *Server) FetchAsset(req *c2pb.FetchAssetRequest, stream c2pb.C2_FetchAssetServer) error {
	ctx, _ := enrichC2Context(stream.Context())

	if srv.fileStore == nil {
		return status.Error(codes.Internal, "file storage is not configured")
	}

	var jwt string
	if tc := req.GetTaskContext(); tc != nil {
		jwt = tc.GetJwt()
	} else if stc := req.GetShellTaskContext(); stc != nil {
		jwt = stc.GetJwt()
	} else {
		return status.Errorf(codes.InvalidArgument, "missing context")
	}

	ctx, beaconID, err := srv.ValidateJWTContext(ctx, jwt)
	if err != nil {
		return err
	}

	// Load Asset
	name := req.GetName()
	a, err := srv.graph.Asset.Query().
		Where(asset.Name(name)).
		Only(ctx)
	if ent.IsNotFound(err) {
		return status.Errorf(codes.NotFound, "%v", err)
	}
	if err != nil {
		return status.Errorf(codes.Internal, "failed to query asset (%q): %v", name, err)
	}
	if a.Status != asset.StatusFINISHED {
		return status.Errorf(codes.NotFound, "asset %q is not ready", name)
	}

	rc, err := srv.fileStore.NewReader(ctx, a.StorageKey)
	if errors.Is(err, filestorage.ErrNotFound) {
		return status.Errorf(codes.NotFound, "asset content not found for %q", name)
	}
	if err != nil {
		return status.Errorf(codes.Internal, "failed to open asset content (%q): %v", name, err)
	}
	defer rc.Close()

	// Set Header Metadata
	stream.SetHeader(metadata.Pairs(
		"sha1-checksum", a.Hash,
		"file-size", fmt.Sprintf("%d", a.Size),
	))

	chunkSize := srv.MaxFileChunkSize
	if chunkSize == 0 {
		chunkSize = 1024 * 1024
	}
	buf := make([]byte, chunkSize)

	// Stream Asset Chunks
	for {
		n, readErr := rc.Read(buf)
		if n > 0 {
			if sendErr := stream.Send(&c2pb.FetchAssetResponse{
				Chunk: buf[:n],
			}); sendErr != nil {
				return status.Errorf(codes.Internal, "failed to send file content: %v", sendErr)
			}
			reportLog.TraceContext(ctx, "sent asset chunk", "asset_id", a.ID, "chunk_size", n)
		}
		if readErr == io.EOF {
			auditAttrs := make([]any, 0, 8)
			auditAttrs = append(auditAttrs, logging.AssetAttrs(a.ID, a.Name, a.Hash, a.Size)...)
			auditAttrs = append(auditAttrs, "beacon_id", beaconID)
			logging.Audit(ctx, "c2", "c2.asset_fetched", "beacon fetched asset", auditAttrs...)
			return nil
		}
		if readErr != nil {
			return status.Errorf(codes.Internal, "failed to read file content: %v", readErr)
		}
	}
}
