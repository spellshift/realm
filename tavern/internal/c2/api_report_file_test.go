package c2_test

import (
	"bytes"
	"context"
	"crypto/sha1"
	"fmt"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/testing/protocmp"
	"realm.pub/tavern/internal/c2"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/c2test"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/hostfile"
)

func TestReportFile(t *testing.T) {
	// Setup Dependencies
	client, graph, close, mintJWT := c2test.New(t)
	defer close()
	ctx := context.Background()

	// Test Data
	existingBeacons := []*ent.Beacon{
		c2test.NewRandomBeacon(ctx, graph),
		c2test.NewRandomBeacon(ctx, graph),
	}
	existingHosts := []*ent.Host{
		existingBeacons[0].QueryHost().OnlyX(ctx),
		existingBeacons[1].QueryHost().OnlyX(ctx),
	}
	existingTasks := []*ent.Task{
		c2test.NewRandomAssignedTask(ctx, graph, existingBeacons[0].Identifier),
		c2test.NewRandomAssignedTask(ctx, graph, existingBeacons[0].Identifier),
		c2test.NewRandomAssignedTask(ctx, graph, existingBeacons[0].Identifier),
		c2test.NewRandomAssignedTask(ctx, graph, existingBeacons[1].Identifier),
	}
	token0 := mintJWT(existingBeacons[0].ID)
	token1 := mintJWT(existingBeacons[1].ID)
	token := token0
	existingHostFiles := []*ent.HostFile{
		graph.HostFile.Create().
			SetPath("/existing/path").
			SetOwner("test_user").
			SetHost(existingHosts[0]).
			SetTask(existingTasks[0]).
			SaveX(ctx),
		graph.HostFile.Create().
			SetPath("/existing/path_2").
			SetOwner("test_user").
			SetHost(existingHosts[0]).
			SetTask(existingTasks[1]).
			SaveX(ctx),
		graph.HostFile.Create().
			SetPath("/existing/path").
			SetOwner("test_user").
			SetHost(existingHosts[0]).
			SetTask(existingTasks[1]).
			SaveX(ctx),
	}
	existingHosts[0].Update().
		AddFiles(
			existingHostFiles[1],
			existingHostFiles[2],
		).
		SaveX(ctx)

	// Test Cases
	tests := []struct {
		name string
		reqs []*c2pb.ReportFileRequest
		host *ent.Host

		wantCode        codes.Code
		wantResp        *c2pb.ReportFileResponse
		wantHostFiles   []string
		wantPath        string
		wantOwner       string
		wantGroup       string
		wantPermissions string
		wantSize        uint64
		wantHash        string
		wantContent     []byte
		wantPreviewType hostfile.PreviewType
		wantPreview     []byte
	}{
		{
			name: "MissingTaskID",
			reqs: []*c2pb.ReportFileRequest{
				{
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/test",
						},
					},
				},
			},
			wantCode: codes.InvalidArgument,
		},
		{
			name: "MissingPath",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: 1234, Jwt: token},
					},
				},
			},
			wantCode: codes.InvalidArgument,
		},
		{
			name: "ForeignBeacon",
			reqs: []*c2pb.ReportFileRequest{{
				Context: &c2pb.ReportFileRequest_TaskContext{
					TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token0},
				},
				Chunk: &epb.File{Metadata: &epb.FileMetadata{Path: "/denied"}},
			}},
			wantCode: codes.NotFound,
		},
		{
			name: "NewFile_Single",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[2].ID), Jwt: token},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path:         "/new/file",
							Owner:        "root",
							Group:        "wheel",
							Permissions:  "0664",
							Size:         999999,
							Sha3_256Hash: "I_AM_IGNORED",
						},
						Chunk: []byte("death"),
					},
				},
			},
			host:     existingHosts[0],
			wantCode: codes.OK,
			wantResp: &c2pb.ReportFileResponse{},
			wantHostFiles: []string{
				"/existing/path",
				"/existing/path_2",
				"/new/file",
			},
			wantPath:        "/new/file",
			wantOwner:       "root",
			wantGroup:       "wheel",
			wantPermissions: "0664",
			wantSize:        5,
			wantHash:        "4f14c08f988ebf91b846da810b1a1b99e988623e",
			wantContent:     []byte("death"),
			wantPreviewType: hostfile.PreviewTypeTEXT,
			wantPreview:     []byte("death"),
		},
		{
			name: "NewFile_MultiChunk",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[2].ID), Jwt: token},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/another/new/file",
						},
						Chunk: []byte("death"),
					},
				},
				{
					Chunk: &epb.File{
						Chunk: []byte("note"),
					},
				},
			},
			host:     existingHosts[0],
			wantCode: codes.OK,
			wantResp: &c2pb.ReportFileResponse{},
			wantHostFiles: []string{
				"/existing/path_2",
				"/existing/path",
				"/new/file",
				"/another/new/file",
			},
			wantPath:        "/another/new/file",
			wantSize:        9,
			wantHash:        "2629bd9820932015240a92995d4719cfb5dbc2c1",
			wantContent:     []byte("deathnote"),
			wantPreviewType: hostfile.PreviewTypeTEXT,
			wantPreview:     []byte("deathnote"),
		},
		{
			name: "Replace_File",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[2].ID), Jwt: token},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/another/new/file",
						},
						Chunk: []byte("replaced"),
					},
				},
			},
			host:     existingHosts[0],
			wantCode: codes.OK,
			wantResp: &c2pb.ReportFileResponse{},
			wantHostFiles: []string{
				"/existing/path_2",
				"/existing/path",
				"/new/file",
				"/another/new/file",
			},
			wantPath:        "/another/new/file",
			wantSize:        8,
			wantHash:        "4da4c43565262b91a66713b9f1a62d5e2952c6b6",
			wantContent:     []byte("replaced"),
			wantPreviewType: hostfile.PreviewTypeTEXT,
			wantPreview:     []byte("replaced"),
		},
		{
			name: "No_Prexisting_Files",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token1},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/no/other/files",
						},
						Chunk: []byte("meow"),
					},
				},
			},
			host:            existingHosts[1],
			wantCode:        codes.OK,
			wantResp:        &c2pb.ReportFileResponse{},
			wantHostFiles:   []string{"/no/other/files"},
			wantPath:        "/no/other/files",
			wantSize:        4,
			wantHash:        "7d5c2a2d6136fbf166211d5183bf66214a247f31",
			wantContent:     []byte("meow"),
			wantPreviewType: hostfile.PreviewTypeTEXT,
			wantPreview:     []byte("meow"),
		},
		{
			name: "SmallImage",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token1},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/image.png",
						},
						// PNG Magic Number
						Chunk: []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
					},
				},
			},
			host:            existingHosts[1],
			wantCode:        codes.OK,
			wantResp:        &c2pb.ReportFileResponse{},
			wantHostFiles:   []string{"/no/other/files", "/image.png"},
			wantPath:        "/image.png",
			wantSize:        16,
			wantHash:        "22f545ac6b50163ce39bac49094c3f64e0858403",
			wantContent:     []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
			wantPreviewType: hostfile.PreviewTypeNONE,
			wantPreview:     nil,
		},
		{
			name: "LargeTextFile",
			reqs: func() []*c2pb.ReportFileRequest {
				data := make([]byte, 600*1024)
				for i := range data {
					data[i] = 'A'
				}
				return []*c2pb.ReportFileRequest{
					{
						Context: &c2pb.ReportFileRequest_TaskContext{
							TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token1},
						},
						Chunk: &epb.File{
							Metadata: &epb.FileMetadata{
								Path: "/large.txt",
							},
							Chunk: data[:300*1024],
						},
					},
					{
						Chunk: &epb.File{
							Chunk: data[300*1024:],
						},
					},
				}
			}(),
			host:            existingHosts[1],
			wantCode:        codes.OK,
			wantResp:        &c2pb.ReportFileResponse{},
			wantHostFiles:   []string{"/no/other/files", "/image.png", "/large.txt"},
			wantPath:        "/large.txt",
			wantSize:        600 * 1024,
			wantPreviewType: hostfile.PreviewTypeTEXT,
			wantPreview: func() []byte {
				data := make([]byte, 100*1024)
				for i := range data {
					data[i] = 'A'
				}
				return data
			}(),
		},
		{
			name: "LargeImageFile",
			reqs: func() []*c2pb.ReportFileRequest {
				data := make([]byte, 600*1024)
				copy(data, []byte("\x89PNG\r\n\x1a\n"))
				return []*c2pb.ReportFileRequest{
					{
						Context: &c2pb.ReportFileRequest_TaskContext{
							TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token1},
						},
						Chunk: &epb.File{
							Metadata: &epb.FileMetadata{
								Path: "/large.png",
							},
							Chunk: data[:300*1024],
						},
					},
					{
						Chunk: &epb.File{
							Chunk: data[300*1024:],
						},
					},
				}
			}(),
			host:            existingHosts[1],
			wantCode:        codes.OK,
			wantResp:        &c2pb.ReportFileResponse{},
			wantHostFiles:   []string{"/no/other/files", "/image.png", "/large.txt", "/large.png"},
			wantPath:        "/large.png",
			wantSize:        600 * 1024,
			wantPreviewType: hostfile.PreviewTypeNONE,
			wantPreview:     nil,
		},
		{
			name: "BinaryFile",
			reqs: []*c2pb.ReportFileRequest{
				{
					Context: &c2pb.ReportFileRequest_TaskContext{
						TaskContext: &c2pb.TaskContext{TaskId: int64(existingTasks[3].ID), Jwt: token1},
					},
					Chunk: &epb.File{
						Metadata: &epb.FileMetadata{
							Path: "/binary.bin",
						},
						Chunk: []byte{0x00, 0x01, 0x02, 0x03, 0xFF, 0xFE, 0xFD},
					},
				},
			},
			host:            existingHosts[1],
			wantCode:        codes.OK,
			wantResp:        &c2pb.ReportFileResponse{},
			wantHostFiles:   []string{"/no/other/files", "/image.png", "/large.txt", "/large.png", "/binary.bin"},
			wantPath:        "/binary.bin",
			wantSize:        7,
			wantPreviewType: hostfile.PreviewTypeNONE,
			wantPreview:     nil,
		},
	}

	// Run Tests
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// gRPC
			rClient, err := client.ReportFile(ctx)
			require.NoError(t, err)
			for _, req := range tc.reqs {
				rClient.Send(req)
			}
			resp, err := rClient.CloseAndRecv()

			// Assert Response Code
			st, _ := status.FromError(err)
			require.Equal(t, tc.wantCode.String(), st.Code().String(), err)
			if status.Code(err) != codes.OK {
				// Do not continue if we expected error code
				return
			}

			// Assert Response
			if diff := cmp.Diff(tc.wantResp, resp, protocmp.Transform()); diff != "" {
				t.Errorf("invalid response (-want +got): %v", diff)
			}

			if tc.host != nil {
				// Load Files
				testHost := graph.Host.GetX(ctx, tc.host.ID)
				testHostFiles := testHost.QueryFiles().AllX(ctx)
				testHostFilePaths := make([]string, 0, len(testHostFiles))
				var testFile *ent.HostFile
				for _, f := range testHostFiles {
					testHostFilePaths = append(testHostFilePaths, f.Path)
					if f.Path == tc.wantPath {
						testFile = f
					}
				}
				require.NotNil(t, testFile, "%q file was not associated with host", tc.wantPath)

				// Assert Files
				sorter := func(a, b string) bool { return a < b }
				if diff := cmp.Diff(tc.wantHostFiles, testHostFilePaths, cmpopts.SortSlices(sorter)); diff != "" {
					t.Errorf("invalid host file associations (-want +got): %v", diff)
				}
				assert.Equal(t, tc.wantPath, testFile.Path)
				assert.Equal(t, tc.wantOwner, testFile.Owner)
				assert.Equal(t, tc.wantGroup, testFile.Group)
				assert.Equal(t, tc.wantPermissions, testFile.Permissions)
				assert.Equal(t, tc.wantSize, testFile.Size)
				if tc.wantHash != "" {
					assert.Equal(t, tc.wantHash, testFile.Hash)
				}
				assert.Equal(t, tc.wantPreviewType, testFile.PreviewType)
				assert.Equal(t, tc.wantPreview, testFile.Preview)
			}
		})
	}

}

func TestReportFile_MaxUploadSizeAndPreallocation(t *testing.T) {
	const maxUploadSize uint64 = 1024

	client, graph, closeSrv, mintJWT := c2test.New(t, c2.WithMaxFileUploadSize(maxUploadSize))
	defer closeSrv()
	ctx := context.Background()

	beacon := c2test.NewRandomBeacon(ctx, graph)
	host := beacon.QueryHost().OnlyX(ctx)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	validToken := mintJWT(beacon.ID)

	t.Run("MultiChunkWithMetadataSize", func(t *testing.T) {
		chunk1 := bytes.Repeat([]byte("a"), 300)
		chunk2 := bytes.Repeat([]byte("b"), 300)
		chunk3 := bytes.Repeat([]byte("c"), 424)
		wantContent := append(append(append([]byte(nil), chunk1...), chunk2...), chunk3...)
		wantHash := fmt.Sprintf("%x", sha1.Sum(wantContent))

		rClient, err := client.ReportFile(ctx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path:        "/exact/limit.bin",
					Owner:       "alice",
					Group:       "staff",
					Permissions: "0600",
					Size:        uint64(len(wantContent)),
				},
				Chunk: chunk1,
			},
		}))
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{Chunk: chunk2},
		}))
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{Chunk: chunk3},
		}))

		resp, err := rClient.CloseAndRecv()
		require.NoError(t, err)
		require.NotNil(t, resp)

		saved, err := host.QueryFiles().Where(hostfile.Path("/exact/limit.bin")).Only(ctx)
		require.NoError(t, err)
		assert.Equal(t, wantContent, saved.Content)
		assert.Equal(t, uint64(len(wantContent)), saved.Size)
		assert.Equal(t, wantHash, saved.Hash)
		assert.Equal(t, "alice", saved.Owner)
		assert.Equal(t, "staff", saved.Group)
		assert.Equal(t, "0600", saved.Permissions)
	})

	t.Run("FailFast_DeclaredSizeExceedsLimit", func(t *testing.T) {
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/too/large.bin",
					Size: maxUploadSize + 1,
				},
				Chunk: []byte("small"),
			},
		}))

		// Do not call CloseSend; server must reject immediately on the first chunk.
		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.ResourceExhausted.String(), status.Code(err).String(), err)

		exists, err := host.QueryFiles().Where(hostfile.Path("/too/large.bin")).Exist(ctx)
		require.NoError(t, err)
		assert.False(t, exists)
	})

	t.Run("MidStream_ExceedsLimitWithZeroMetadataSize", func(t *testing.T) {
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/stream/zero-size.bin",
					Size: 0,
				},
				Chunk: bytes.Repeat([]byte("x"), 600),
			},
		}))
		_ = rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{
				Chunk: bytes.Repeat([]byte("y"), 600),
			},
		})

		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.ResourceExhausted.String(), status.Code(err).String(), err)

		exists, err := host.QueryFiles().Where(hostfile.Path("/stream/zero-size.bin")).Exist(ctx)
		require.NoError(t, err)
		assert.False(t, exists)
	})

	t.Run("MidStream_ExceedsLimitWithSpoofedSmallMetadataSize", func(t *testing.T) {
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/stream/spoofed-small.bin",
					Size: 16,
				},
				Chunk: bytes.Repeat([]byte("x"), 600),
			},
		}))
		_ = rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{
				Chunk: bytes.Repeat([]byte("y"), 600),
			},
		})

		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.ResourceExhausted.String(), status.Code(err).String(), err)

		exists, err := host.QueryFiles().Where(hostfile.Path("/stream/spoofed-small.bin")).Exist(ctx)
		require.NoError(t, err)
		assert.False(t, exists)
	})

	t.Run("FailFast_InvalidJWTWithHugeMetadataSize", func(t *testing.T) {
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: "invalid.jwt.token"},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/unauth/huge.bin",
					Size: 1 << 60,
				},
				Chunk: []byte("nope"),
			},
		}))

		// Do not call CloseSend; server must reject auth immediately before size checks or allocation.
		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.PermissionDenied.String(), status.Code(err).String(), err)
	})

	t.Run("FailFast_MissingTaskIDStreamingOverLimit", func(t *testing.T) {
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{Path: "/no-task/overflow.bin"},
				Chunk:    bytes.Repeat([]byte("z"), 600),
			},
		}))

		// Do not call CloseSend; server must reject missing task context immediately on message 1.
		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.InvalidArgument.String(), status.Code(err).String(), err)
	})

	t.Run("EmptyPathWithHugeSize", func(t *testing.T) {
		rClient, err := client.ReportFile(ctx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "",
					Size: 1 << 60,
				},
			},
		}))

		_, err = rClient.CloseAndRecv()
		require.Equal(t, codes.InvalidArgument.String(), status.Code(err).String(), err)
	})

	t.Run("GrowingFileWithinLimit", func(t *testing.T) {
		chunk1 := bytes.Repeat([]byte("g"), 100)
		chunk2 := bytes.Repeat([]byte("h"), 200)
		wantContent := append(append([]byte(nil), chunk1...), chunk2...)
		wantHash := fmt.Sprintf("%x", sha1.Sum(wantContent))

		rClient, err := client.ReportFile(ctx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/growing/file.bin",
					Size: 100,
				},
				Chunk: chunk1,
			},
		}))
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Chunk: &epb.File{Chunk: chunk2},
		}))

		resp, err := rClient.CloseAndRecv()
		require.NoError(t, err)
		require.NotNil(t, resp)

		saved, err := host.QueryFiles().Where(hostfile.Path("/growing/file.bin")).Only(ctx)
		require.NoError(t, err)
		assert.Equal(t, wantContent, saved.Content)
		assert.Equal(t, uint64(len(wantContent)), saved.Size)
		assert.Equal(t, wantHash, saved.Hash)
	})

	t.Run("FailFast_ForeignBeaconWithLargeDeclaredSize", func(t *testing.T) {
		otherBeacon := c2test.NewRandomBeacon(ctx, graph)
		otherToken := mintJWT(otherBeacon.ID)

		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()

		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_TaskContext{
				TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: otherToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/foreign/large.bin",
					Size: maxUploadSize,
				},
				Chunk: []byte("nope"),
			},
		}))

		// Do not call CloseSend; ownership must fail fast before preallocation.
		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.NotFound.String(), status.Code(err).String(), err)
	})

	t.Run("ShellTaskContext_SizeLimit", func(t *testing.T) {
		user := graph.User.Create().
			SetOauthID("report-file-shell-user").
			SetName("report-file-shell-user").
			SetPhotoURL("https://example.com/photo.png").
			SaveX(ctx)
		shell := graph.Shell.Create().
			SetBeacon(beacon).
			SetOwner(user).
			SetData([]byte{}).
			SaveX(ctx)
		shellTask := graph.ShellTask.Create().
			SetShell(shell).
			SetCreator(user).
			SetInput("report").
			SetStreamID("report-file-stream").
			SetSequenceID(1).
			SaveX(ctx)

		// Oversized declared metadata fails fast on chunk 1.
		callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		rClient, err := client.ReportFile(callCtx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_ShellTaskContext{
				ShellTaskContext: &c2pb.ShellTaskContext{ShellTaskId: int64(shellTask.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/shell/too-big.bin",
					Size: maxUploadSize + 1,
				},
				Chunk: []byte("a"),
			},
		}))
		err = rClient.RecvMsg(&c2pb.ReportFileResponse{})
		require.Equal(t, codes.ResourceExhausted.String(), status.Code(err).String(), err)

		// Within-limit ShellTaskContext upload succeeds.
		payload := bytes.Repeat([]byte("s"), 512)
		rClient, err = client.ReportFile(ctx)
		require.NoError(t, err)
		require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
			Context: &c2pb.ReportFileRequest_ShellTaskContext{
				ShellTaskContext: &c2pb.ShellTaskContext{ShellTaskId: int64(shellTask.ID), Jwt: validToken},
			},
			Chunk: &epb.File{
				Metadata: &epb.FileMetadata{
					Path: "/shell/ok.bin",
					Size: uint64(len(payload)),
				},
				Chunk: payload,
			},
		}))
		resp, err := rClient.CloseAndRecv()
		require.NoError(t, err)
		require.NotNil(t, resp)

		saved, err := host.QueryFiles().Where(hostfile.Path("/shell/ok.bin")).Only(ctx)
		require.NoError(t, err)
		assert.Equal(t, payload, saved.Content)
		assert.Equal(t, uint64(len(payload)), saved.Size)
	})
}

func TestReportFile_UnlimitedMaxUploadSizeCapsPreallocation(t *testing.T) {
	client, graph, closeSrv, mintJWT := c2test.New(t, nil, c2.WithMaxFileUploadSize(0))
	defer closeSrv()
	ctx := context.Background()

	beacon := c2test.NewRandomBeacon(ctx, graph)
	host := beacon.QueryHost().OnlyX(ctx)
	task := c2test.NewRandomAssignedTask(ctx, graph, beacon.Identifier)
	validToken := mintJWT(beacon.ID)

	payload := []byte("small payload with absurd declared size")
	rClient, err := client.ReportFile(ctx)
	require.NoError(t, err)
	require.NoError(t, rClient.Send(&c2pb.ReportFileRequest{
		Context: &c2pb.ReportFileRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{TaskId: int64(task.ID), Jwt: validToken},
		},
		Chunk: &epb.File{
			Metadata: &epb.FileMetadata{
				Path: "/unlimited/huge-declared.bin",
				Size: 1 << 60,
			},
			Chunk: payload,
		},
	}))

	resp, err := rClient.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, resp)

	saved, err := host.QueryFiles().Where(hostfile.Path("/unlimited/huge-declared.bin")).Only(ctx)
	require.NoError(t, err)
	assert.Equal(t, payload, saved.Content)
	assert.Equal(t, uint64(len(payload)), saved.Size)
}
