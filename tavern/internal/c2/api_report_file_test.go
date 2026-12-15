package c2_test

import (
	"context"
	"io"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/testing/protocmp"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/c2test"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/hostfile"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestReportFile(t *testing.T) {
	// Setup Dependencies
	store := mem.New()
	client, graph, close, mintJWT := c2test.NewWithFileStorage(t, store)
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
				if len(tc.wantContent) > 0 {
					rc, err := store.NewReader(ctx, testFile.StorageKey)
					require.NoError(t, err)
					content, err := io.ReadAll(rc)
					require.NoError(t, err)
					require.NoError(t, rc.Close())
					assert.Equal(t, tc.wantContent, content)
				}
			}
		})
	}

}
