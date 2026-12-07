package cryptocodec_test

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/c2/epb"
	"realm.pub/tavern/internal/cryptocodec"
	"realm.pub/tavern/portals/portalpb"
)

type bwAccumulator struct {
	c2sMsgs     int
	s2cMsgs     int
	legacyBytes int64
	pqcBytes    int64
}

func (a *bwAccumulator) exchange(t *testing.T, client *testClient, srv *cryptocodec.CryptoSvc, reqMsg proto.Message, respMsgs ...proto.Message) {
	t.Helper()
	const legacyFrameOverhead = 72
	reqRaw, err := proto.Marshal(reqMsg)
	require.NoError(t, err)

	var reqWire []byte
	if client.currentTicket() == nil {
		reqWire = client.handshakeFrame(reqRaw)
	} else {
		reqWire = client.sessionFrame(reqRaw)
	}

	decReq, sess := srv.Decrypt(reqWire)
	require.NotNil(t, sess)
	require.True(t, bytes.Equal(reqRaw, decReq))

	a.c2sMsgs++
	a.legacyBytes += int64(len(reqRaw) + legacyFrameOverhead)
	a.pqcBytes += int64(len(reqWire))

	for _, respMsg := range respMsgs {
		respRaw, err := proto.Marshal(respMsg)
		require.NoError(t, err)
		respWire := srv.Encrypt(respRaw)
		opened, err := client.openResponse(respWire)
		require.NoError(t, err)
		require.True(t, bytes.Equal(respRaw, opened.plaintext))
		if opened.hdr == hdrRespWithTicket {
			client.setTicket(opened.ticket)
		}

		a.s2cMsgs++
		a.legacyBytes += int64(len(respRaw) + legacyFrameOverhead)
		a.pqcBytes += int64(len(respWire))
	}
}

func TestPQC_BandwidthUnder110Percent(t *testing.T) {
	keys := newServerKeys(t, newSecretsPath(t))
	srv := newCryptoSvc(keys)

	claimReq := &c2pb.ClaimTasksRequest{
		Beacon: &c2pb.Beacon{
			Identifier: "550e8400-e29b-41d4-a716-446655440000",
			Principal:  "root",
			Host: &c2pb.Host{
				Identifier: "0f18f1ff-a91d-4215-88fe-0025c1251f58",
				Name:       "prod-app-node-01",
				Platform:   c2pb.Host_PLATFORM_LINUX,
				PrimaryIp:  "10.24.16.42",
				Subnet:     "10.24.16.0/24",
			},
			Agent: &c2pb.Agent{Identifier: "imix-v0.4.2"},
			AvailableTransports: &c2pb.AvailableTransports{
				Transports: []*c2pb.Transport{
					{
						Uri:      "https://c2.example.com:443",
						Interval: 5,
						Type:     c2pb.Transport_TRANSPORT_GRPC,
					},
				},
				ActiveIndex: 0,
			},
		},
	}
	claimEmptyResp := &c2pb.ClaimTasksResponse{}

	sampleJWT := strings.Repeat("eyJhbGciOiJFZERTQSJ9.", 5)
	reportOutputReq := &c2pb.ReportOutputRequest{
		Message: &c2pb.ReportOutputRequest_TaskOutput{
			TaskOutput: &c2pb.ReportTaskOutputMessage{
				Context: &c2pb.TaskContext{TaskId: 1001, Jwt: sampleJWT},
				Output: &c2pb.TaskOutput{
					Id:             1001,
					Output:         strings.Repeat("uid=0(root) gid=0(root) groups=0(root)\n", 32),
					ExecStartedAt:  timestamppb.Now(),
					ExecFinishedAt: timestamppb.Now(),
				},
			},
		},
	}
	reportOutputResp := &c2pb.ReportOutputResponse{}

	reportCredReq := &c2pb.ReportCredentialRequest{
		Context: &c2pb.ReportCredentialRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{TaskId: 1004, Jwt: sampleJWT},
		},
		Credential: &epb.Credential{
			Principal: "svc_backup",
			Secret:    "P@ssw0rd-2026-Prod!",
			Kind:      epb.Credential_KIND_PASSWORD,
		},
	}
	reportCredResp := &c2pb.ReportCredentialResponse{}

	procs := make([]*epb.Process, 25)
	for i := range procs {
		procs[i] = &epb.Process{
			Pid:       uint64(1000 + i),
			Ppid:      1,
			Name:      fmt.Sprintf("worker-%02d", i),
			Principal: "root",
			Path:      fmt.Sprintf("/usr/local/bin/worker-%02d", i),
			Cmd:       fmt.Sprintf("/usr/local/bin/worker-%02d --serve", i),
			Cwd:       "/var/lib/worker",
			Status:    epb.Process_STATUS_RUN,
			StartTime: 1735689600,
		}
	}
	reportProcListReq := &c2pb.ReportProcessListRequest{
		Context: &c2pb.ReportProcessListRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{TaskId: 1005, Jwt: sampleJWT},
		},
		List: &epb.ProcessList{List: procs},
	}
	reportProcListResp := &c2pb.ReportProcessListResponse{}

	fetchAssetReq := &c2pb.FetchAssetRequest{
		Context: &c2pb.FetchAssetRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{TaskId: 1002, Jwt: sampleJWT},
		},
		Name: "operator-payload.bin",
	}
	assetChunk := &c2pb.FetchAssetResponse{Chunk: bytes.Repeat([]byte{0xAB}, 1024*1024)}

	portalReq := &c2pb.CreatePortalRequest{
		Context: &c2pb.CreatePortalRequest_TaskContext{
			TaskContext: &c2pb.TaskContext{TaskId: 1003, Jwt: sampleJWT},
		},
		Mote: &portalpb.Mote{
			StreamId: "550e8400-e29b-41d4-a716-446655440001",
			SeqId:    42,
			Payload: &portalpb.Mote_Tcp{
				Tcp: &portalpb.TCPPayload{
					DstAddr: "10.0.0.5",
					DstPort: 22,
					Data:    bytes.Repeat([]byte("A"), 512),
				},
			},
		},
	}
	portalResp := &c2pb.CreatePortalResponse{
		Mote: &portalpb.Mote{
			StreamId: "550e8400-e29b-41d4-a716-446655440001",
			SeqId:    42,
			Payload: &portalpb.Mote_Tcp{
				Tcp: &portalpb.TCPPayload{
					DstAddr: "10.0.0.5",
					DstPort: 22,
					Data:    bytes.Repeat([]byte("B"), 512),
				},
			},
		},
	}

	taskClaimResp := &c2pb.ClaimTasksResponse{
		Tasks: []*c2pb.Task{
			{
				Id:        1001,
				QuestName: "enum-host",
				Jwt:       sampleJWT,
				Tome: &epb.Tome{
					Eldritch:  `print(sys.info())`,
					FileNames: []string{"sysinfo.eldritch"},
				},
			},
		},
	}

	type scenarioSpec struct {
		name         string
		heartbeats   int
		taskClaims   int
		outputs      int
		creds        int
		procLists    int
		assetFetches int
		assetChunks  int
		portalMotes  int
		rotations    int
	}

	scenarios := []scenarioSpec{
		{
			name:       "24h_ClaimTasks_5s",
			heartbeats: 17280,
		},
		{
			name:       "24h_ClaimTasks_60s",
			heartbeats: 1440,
		},
		{
			name:         "24h_Mixed_Ops_60s",
			heartbeats:   1440,
			taskClaims:   48,
			outputs:      48,
			creds:        12,
			procLists:    24,
			assetFetches: 2,
			assetChunks:  4,
			portalMotes:  500,
			rotations:    1,
		},
		{
			name:         "24h_Interactive_5s",
			heartbeats:   17280,
			taskClaims:   120,
			outputs:      120,
			creds:        24,
			procLists:    48,
			assetFetches: 4,
			assetChunks:  2,
			portalMotes:  2000,
			rotations:    1,
		},
		{
			name:         "FetchAsset_8MB_Stream",
			assetFetches: 1,
			assetChunks:  8,
		},
		{
			name:        "CreatePortal_1000_Motes",
			portalMotes: 1000,
		},
	}

	var table strings.Builder
	fmt.Fprintf(&table, "\n%-26s | %10s | %10s | %12s | %12s | %10s | %8s\n",
		"Scenario", "C2S Msgs", "S2C Msgs", "Legacy Bytes", "PQC Bytes", "Delta", "Ratio")
	fmt.Fprintf(&table, "%s\n", strings.Repeat("-", 104))

	for _, sc := range scenarios {
		client := newTestClient(t, keys.PublicKey())
		var acc bwAccumulator

		rotateAt := -1
		if sc.rotations > 0 && sc.heartbeats > 1 {
			rotateAt = sc.heartbeats / 2
		}
		for i := 0; i < sc.heartbeats; i++ {
			if i == rotateAt {
				client.forceNewHandshake()
			}
			acc.exchange(t, client, &srv, claimReq, claimEmptyResp)
		}
		for i := 0; i < sc.taskClaims; i++ {
			acc.exchange(t, client, &srv, claimReq, taskClaimResp)
		}
		for i := 0; i < sc.outputs; i++ {
			acc.exchange(t, client, &srv, reportOutputReq, reportOutputResp)
		}
		for i := 0; i < sc.creds; i++ {
			acc.exchange(t, client, &srv, reportCredReq, reportCredResp)
		}
		for i := 0; i < sc.procLists; i++ {
			acc.exchange(t, client, &srv, reportProcListReq, reportProcListResp)
		}
		for i := 0; i < sc.assetFetches; i++ {
			chunks := make([]proto.Message, sc.assetChunks)
			for j := 0; j < sc.assetChunks; j++ {
				chunks[j] = assetChunk
			}
			acc.exchange(t, client, &srv, fetchAssetReq, chunks...)
		}
		for i := 0; i < sc.portalMotes; i++ {
			acc.exchange(t, client, &srv, portalReq, portalResp)
		}

		ratio := (float64(acc.pqcBytes) / float64(acc.legacyBytes)) * 100.0
		delta := acc.pqcBytes - acc.legacyBytes
		fmt.Fprintf(&table, "%-26s | %10d | %10d | %12d | %12d | %+10d | %7.3f%%\n",
			sc.name, acc.c2sMsgs, acc.s2cMsgs, acc.legacyBytes, acc.pqcBytes, delta, ratio)
		assert.Less(t, ratio, 110.0, "scenario %s exceeded 110%% bandwidth budget (got %.3f%%)", sc.name, ratio)
	}

	t.Log(table.String())
}
