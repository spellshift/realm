package c2_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"testing"

	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/c2test"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/filestorage"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestFetchAsset(t *testing.T) {
	// Setup Dependencies
	store := mem.New()
	client, graph, close, mintJWT := c2test.NewWithFileStorage(t, store)
	defer close()
	ctx := context.Background()

	token := mintJWT(c2test.NewRandomBeacon(ctx, graph).ID)

	// Test Cases
	type testCase struct {
		name     string
		fileName string
		fileSize int
		req      *c2pb.FetchAssetRequest
		wantCode codes.Code
	}
	tests := []testCase{
		{
			name:     "Small_File",
			fileName: "small_file",
			fileSize: 100,
			req:      &c2pb.FetchAssetRequest{Name: "small_file"},
			wantCode: codes.OK,
		},
		{
			name:     "Large_File",
			fileName: "large_file",
			fileSize: 1024 * 1024 * 10, // 10 MB
			req:      &c2pb.FetchAssetRequest{Name: "large_file"},
			wantCode: codes.OK,
		},
		{
			name:     "Shared_Asset_Shell_Context",
			fileName: "shared_asset",
			fileSize: 100,
			req: &c2pb.FetchAssetRequest{
				Name: "shared_asset",
				Context: &c2pb.FetchAssetRequest_ShellTaskContext{
					ShellTaskContext: &c2pb.ShellTaskContext{ShellTaskId: 999},
				},
			},
			wantCode: codes.OK,
		},
		{
			name:     "File Not Found",
			fileName: "n/a",
			fileSize: 0,
			req:      &c2pb.FetchAssetRequest{Name: "this_file_does_not_exist"},
			wantCode: codes.NotFound,
		},
	}

	testHandler := func(t *testing.T, tc testCase) {
		// Create Asset
		var a *ent.Asset
		var expectedData []byte
		if tc.fileSize > 0 {
			// Generate Random Content
			data := make([]byte, tc.fileSize)
			_, err := rand.Read(data)
			require.NoError(t, err)
			expectedData = data

			key := filestorage.NewKey(filestorage.PrefixAssets)
			writer, err := store.NewWriter(ctx, key)
			require.NoError(t, err)
			_, err = writer.Write(data)
			require.NoError(t, err)
			require.NoError(t, writer.Close())
			digest := sha1.Sum(data)

			a = graph.Asset.Create().
				SetName(tc.fileName).
				SetStorageKey(key).
				SetSize(len(data)).
				SetHash(hex.EncodeToString(digest[:])).
				SaveX(ctx)
		}

		// Ensure request contains JWT
		if tc.req.Context == nil {
			tc.req.Context = &c2pb.FetchAssetRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{Jwt: token},
			}
		} else {
			switch c := tc.req.Context.(type) {
			case *c2pb.FetchAssetRequest_TaskContext:
				c.TaskContext.Jwt = token
			case *c2pb.FetchAssetRequest_ShellTaskContext:
				c.ShellTaskContext.Jwt = token
			}
		}

		// Send Request
		stream, err := client.FetchAsset(ctx, tc.req)
		require.NoError(t, err)

		// Read All Chunks
		var buf bytes.Buffer
		for {
			// Receive Chunk
			resp, err := stream.Recv()
			if errors.Is(err, io.EOF) {
				break
			}

			if err != nil {
				st, ok := status.FromError(err)
				require.True(t, ok)
				// Check Status
				require.Equal(t, tc.wantCode.String(), st.Code().String())
				if st.Code() != codes.OK {
					// Do not continue if we expected error code
					return
				}
			}

			// Write Chunk
			if resp != nil {
				_, err = buf.Write(resp.Chunk)
				require.NoError(t, err)
			}
		}

		// Assert Content
		if a != nil {
			assert.Equal(t, expectedData, buf.Bytes())

			// Assert Headers
			metadata, err := stream.Header()
			require.NoError(t, err)
			require.Len(t, metadata.Get("sha1-checksum"), 1)
			assert.Equal(t, a.Hash, metadata.Get("sha1-checksum")[0])
			require.Len(t, metadata.Get("file-size"), 1)
			assert.Equal(t, fmt.Sprintf("%d", a.Size), metadata.Get("file-size")[0])
		}
	}

	// Run Tests
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			testHandler(t, tc)
		})
	}

	t.Run("PendingAssetNotFound", func(t *testing.T) {
		pending := graph.Asset.Create().
			SetName("pending_asset").
			SetStatus("IN_PROGRESS").
			SaveX(ctx)
		stream, err := client.FetchAsset(ctx, &c2pb.FetchAssetRequest{
			Name: pending.Name,
			Context: &c2pb.FetchAssetRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{Jwt: token},
			},
		})
		require.NoError(t, err)
		_, err = stream.Recv()
		require.Equal(t, codes.NotFound, status.Code(err))
	})

	t.Run("MissingStorageObjectNotFound", func(t *testing.T) {
		missing := graph.Asset.Create().
			SetName("missing_blob_asset").
			SetSize(16).
			SaveX(ctx)
		stream, err := client.FetchAsset(ctx, &c2pb.FetchAssetRequest{
			Name: missing.Name,
			Context: &c2pb.FetchAssetRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{Jwt: token},
			},
		})
		require.NoError(t, err)
		_, err = stream.Recv()
		require.Equal(t, codes.NotFound, status.Code(err))
	})

	t.Run("NilFileStorageInternalError", func(t *testing.T) {
		nilClient, nilGraph, closeNil, mintNilJWT := c2test.NewWithFileStorage(t, nil)
		defer closeNil()
		nilToken := mintNilJWT(c2test.NewRandomBeacon(ctx, nilGraph).ID)
		stream, err := nilClient.FetchAsset(ctx, &c2pb.FetchAssetRequest{
			Name: "anything",
			Context: &c2pb.FetchAssetRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{Jwt: nilToken},
			},
		})
		require.NoError(t, err)
		_, err = stream.Recv()
		require.Equal(t, codes.Internal, status.Code(err))
	})
}
