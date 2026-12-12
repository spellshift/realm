package builder_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"net"
	"testing"

	"github.com/99designs/gqlgen/client"
	_ "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	"realm.pub/tavern/internal/builder"
	"realm.pub/tavern/internal/builder/builderpb"
	"realm.pub/tavern/internal/builder/executor"
	"realm.pub/tavern/internal/c2/c2pb"
	"realm.pub/tavern/internal/ent/enttest"
	"realm.pub/tavern/internal/filestorage/mem"
)

func TestExecutorIntegration_ClaimAndExecuteWithMock(t *testing.T) {
	ctx := context.Background()

	// Full infrastructure setup
	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	// Register builder
	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	// Get builder DB entity
	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)

	profile := graph.BuildProfile.Create().
		SetName("defaultprofile").
		SetBuildImage("golang:1.21").
		SetDescription("The default profile").
		SaveX(ctx)

	// Create a build task
	bt := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SaveX(ctx)

	// Setup gRPC
	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(mem.New()))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	// Claim the task
	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)
	assert.Equal(t, int64(bt.ID), claimResp.Tasks[0].Id)

	// Execute using mock executor
	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "Building for linux..."
		outputCh <- "Success"
		return &executor.BuildResult{}, nil
	}

	task := claimResp.Tasks[0]
	outputCh := make(chan string, 64)
	errorCh := make(chan string, 64)

	_, buildErr := mock.Build(ctx, executor.BuildSpec{
		TaskID:      task.Id,
		TargetOS:    task.TargetOs,
		BuildImage:  task.BuildImage,
		BuildScript: task.BuildScript,
	}, outputCh, errorCh)
	require.NoError(t, buildErr)

	// Channels are closed by Build; drain and stream them.
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	for line := range outputCh {
		require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
			TaskId: task.Id,
			Output: line,
		}))
	}

	// Send final message
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Finished: true,
	}))

	resp, err := stream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, resp)

	// Verify the task was updated in the database
	reloaded := graph.BuildTask.GetX(ctx, bt.ID)
	assert.Equal(t, "Building for linux...\nSuccess", reloaded.Output)
	assert.False(t, reloaded.FinishedAt.IsZero())
	assert.Empty(t, reloaded.Error)
}

func TestExecutorIntegration_ClaimAndExecuteWithMockError(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)
	profile := graph.BuildProfile.Create().
		SetName("defaultprofile2").
		SetBuildImage("golang:1.21").
		SetDescription("The default profile2").
		SaveX(ctx)

	bt := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SaveX(ctx)

	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(mem.New()))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)

	// Execute using mock that fails
	mock := executor.NewMockExecutor()
	mock.BuildFn = func(ctx context.Context, spec executor.BuildSpec, outputCh chan<- string, errorCh chan<- string) (*executor.BuildResult, error) {
		outputCh <- "Compiling..."
		errorCh <- "fatal: cannot find package"
		return &executor.BuildResult{}, errors.New("exit code 1")
	}

	task := claimResp.Tasks[0]
	outputCh := make(chan string, 64)
	errorCh := make(chan string, 64)

	_, buildErr := mock.Build(ctx, executor.BuildSpec{
		TaskID:      task.Id,
		TargetOS:    task.TargetOs,
		BuildImage:  task.BuildImage,
		BuildScript: task.BuildScript,
	}, outputCh, errorCh)
	require.Error(t, buildErr)

	// Channels are closed by Build; drain and stream them.
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	for line := range outputCh {
		require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
			TaskId: task.Id,
			Output: line,
		}))
	}
	for line := range errorCh {
		require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
			TaskId: task.Id,
			Error:  line,
		}))
	}

	// Send final message with build error
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Error:    buildErr.Error(),
		Finished: true,
	}))

	resp, err := stream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, resp)

	// Verify the task was updated
	reloaded := graph.BuildTask.GetX(ctx, bt.ID)
	assert.Equal(t, "Compiling...", reloaded.Output)
	assert.Contains(t, reloaded.Error, "fatal: cannot find package")
	assert.Contains(t, reloaded.Error, "exit code 1")
	assert.False(t, reloaded.FinishedAt.IsZero())
}

func TestExecutorIntegration_StreamBuildOutput(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)

	profile := graph.BuildProfile.Create().
		SetName("defaultprofile3").
		SetBuildImage("golang:1.21").
		SetDescription("The default profile3").
		SaveX(ctx)

	bt := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SaveX(ctx)

	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(mem.New()))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	// Claim the task
	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)

	task := claimResp.Tasks[0]

	// Open stream
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	// Send output messages
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: task.Id,
		Output: "Building for linux...",
	}))
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: task.Id,
		Output: "Compiling main.go",
	}))

	// Send final message
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Finished: true,
	}))

	// Close and receive response
	resp, err := stream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, resp)

	// Verify DB state
	reloaded := graph.BuildTask.GetX(ctx, bt.ID)
	assert.Equal(t, "Building for linux...\nCompiling main.go", reloaded.Output)
	assert.False(t, reloaded.FinishedAt.IsZero())
	assert.False(t, reloaded.StartedAt.IsZero())
	assert.Empty(t, reloaded.Error)
}

func TestExecutorIntegration_StreamBuildOutputWithError(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)

	profile := graph.BuildProfile.Create().
		SetName("defaultprofile4").
		SetBuildImage("golang:1.21").
		SetDescription("The default profile4").
		SaveX(ctx)
	placeholder := graph.Asset.Create().SetName("build/linux/bin/failing-build").SetStatus("IN_PROGRESS").SaveX(ctx)

	bt := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SetArtifact(placeholder).
		SaveX(ctx)

	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(mem.New()))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)

	task := claimResp.Tasks[0]

	// Open stream
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	// Send output + error lines
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: task.Id,
		Output: "Compiling...",
	}))
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: task.Id,
		Error:  "fatal: cannot find package",
	}))
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Error:    "exit code 1",
		Finished: true,
	}))

	resp, err := stream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, resp)

	reloaded := graph.BuildTask.GetX(ctx, bt.ID)
	assert.Equal(t, "Compiling...", reloaded.Output)
	assert.Contains(t, reloaded.Error, "fatal: cannot find package")
	assert.Contains(t, reloaded.Error, "exit code 1")
	assert.False(t, reloaded.FinishedAt.IsZero())
	assert.False(t, reloaded.StartedAt.IsZero())
	assert.Equal(t, "ERROR", string(graph.Asset.GetX(ctx, placeholder.ID).Status))
}

func TestExecutorIntegration_UploadBuildArtifact(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)

	profile := graph.BuildProfile.Create().
		SetName("defaultprofile5").
		SetBuildImage("golang:1.21").
		SetDescription("The default profile5").
		SaveX(ctx)

	graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build -o /app/output/binary ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetArtifactPath("/app/output/binary").
		SetBuilderID(builders[0].ID).
		SaveX(ctx)

	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	store := mem.New()
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(store))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)
	uploadAgain := func(taskID int64, content []byte) (*builderpb.UploadBuildArtifactResponse, error) {
		stream, err := authClient.UploadBuildArtifact(ctx)
		if err != nil {
			return nil, err
		}
		if err := stream.Send(&builderpb.UploadBuildArtifactRequest{TaskId: taskID, Chunk: content}); err != nil {
			return nil, err
		}
		return stream.CloseAndRecv()
	}

	// Claim the task
	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)
	assert.Equal(t, "/app/output/binary", claimResp.Tasks[0].ArtifactPath)

	task := claimResp.Tasks[0]

	// Stream build output and finish
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: task.Id,
		Output: "Build completed",
	}))
	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Finished: true,
	}))

	_, err = stream.CloseAndRecv()
	require.NoError(t, err)

	// Upload artifact
	artifactData := []byte("fake-binary-content-for-testing")
	artifactStream, err := authClient.UploadBuildArtifact(ctx)
	require.NoError(t, err)

	require.NoError(t, artifactStream.Send(&builderpb.UploadBuildArtifactRequest{
		TaskId:       task.Id,
		ArtifactName: "binary",
		Chunk:        artifactData,
	}))

	artifactResp, err := artifactStream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, artifactResp)
	assert.Greater(t, artifactResp.AssetId, int64(0))

	// Verify the asset was created
	asset, err := graph.Asset.Get(ctx, int(artifactResp.AssetId))
	require.NoError(t, err)
	assert.Contains(t, asset.Name, "build/linux/bin/imix-")
	assert.Equal(t, artifactData, readTestAsset(t, store, asset.StorageKey))
	assert.Equal(t, len(artifactData), asset.Size)
	assert.Equal(t, "FINISHED", string(asset.Status))
	legacyAssetCount := graph.Asset.Query().CountX(ctx)
	repeated, err := uploadAgain(task.Id, artifactData)
	require.NoError(t, err)
	assert.Equal(t, artifactResp.AssetId, repeated.AssetId)
	_, err = uploadAgain(task.Id, []byte("different binary"))
	assert.Equal(t, codes.FailedPrecondition, status.Code(err))
	assert.Equal(t, legacyAssetCount, graph.Asset.Query().CountX(ctx))
	legacyAfter := graph.Asset.GetX(ctx, asset.ID)
	assert.Equal(t, asset.StorageKey, legacyAfter.StorageKey)
	assert.Equal(t, artifactData, readTestAsset(t, store, legacyAfter.StorageKey))
	assert.Equal(t, asset.Status, legacyAfter.Status)
	assert.Equal(t, asset.Hash, legacyAfter.Hash)
	assert.Equal(t, asset.LastModifiedAt, legacyAfter.LastModifiedAt)

	placeholder := graph.Asset.Create().SetName("build/linux/bin/pending-build").SetStatus("IN_PROGRESS").SaveX(ctx)
	pendingTask := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("go build ./...").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SetArtifact(placeholder).
		SaveX(ctx)
	outputStream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)
	require.NoError(t, outputStream.Send(&builderpb.StreamBuildTaskOutputRequest{TaskId: int64(pendingTask.ID), Error: "compiler warning"}))
	require.NoError(t, outputStream.Send(&builderpb.StreamBuildTaskOutputRequest{TaskId: int64(pendingTask.ID), Finished: true}))
	_, err = outputStream.CloseAndRecv()
	require.NoError(t, err)
	assert.Equal(t, "IN_PROGRESS", string(graph.Asset.GetX(ctx, placeholder.ID).Status))

	artifactStream, err = authClient.UploadBuildArtifact(ctx)
	require.NoError(t, err)
	require.NoError(t, artifactStream.Send(&builderpb.UploadBuildArtifactRequest{TaskId: int64(pendingTask.ID), Chunk: artifactData}))
	artifactResp, err = artifactStream.CloseAndRecv()
	require.NoError(t, err)
	assert.Equal(t, int64(placeholder.ID), artifactResp.AssetId)
	finishedAsset := graph.Asset.GetX(ctx, placeholder.ID)
	assert.Equal(t, "FINISHED", string(finishedAsset.Status))
	assert.Equal(t, artifactData, readTestAsset(t, store, finishedAsset.StorageKey))
	repeated, err = uploadAgain(int64(pendingTask.ID), artifactData)
	require.NoError(t, err)
	assert.Equal(t, int64(placeholder.ID), repeated.AssetId)
	_, err = uploadAgain(int64(pendingTask.ID), []byte("different binary"))
	assert.Equal(t, codes.FailedPrecondition, status.Code(err))
	placeholderAfter := graph.Asset.GetX(ctx, placeholder.ID)
	assert.Equal(t, finishedAsset.StorageKey, placeholderAfter.StorageKey)
	assert.Equal(t, artifactData, readTestAsset(t, store, placeholderAfter.StorageKey))
	assert.Equal(t, finishedAsset.Status, placeholderAfter.Status)
	assert.Equal(t, finishedAsset.Hash, placeholderAfter.Hash)
	assert.Equal(t, finishedAsset.LastModifiedAt, placeholderAfter.LastModifiedAt)

	// Mid-stream task_id change must be rejected with InvalidArgument.
	mismatchStream, err := authClient.UploadBuildArtifact(ctx)
	require.NoError(t, err)
	require.NoError(t, mismatchStream.Send(&builderpb.UploadBuildArtifactRequest{TaskId: int64(pendingTask.ID), Chunk: []byte("part1")}))
	require.NoError(t, mismatchStream.Send(&builderpb.UploadBuildArtifactRequest{TaskId: int64(task.Id), Chunk: []byte("part2")}))
	_, err = mismatchStream.CloseAndRecv()
	assert.Equal(t, codes.InvalidArgument, status.Code(err))
}

func TestExecutorIntegration_ClaimAndExecuteWithLocalExecutor(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)

	// Register builder
	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	// Create profile via createBuildProfile mutation
	var profileResp struct {
		CreateBuildProfile struct {
			ID   string
			Name string
		}
	}
	err = gqlClient.Post(`mutation createProfile($input: CreateBuildProfileInput!) {
		createBuildProfile(input: $input) {
			id
			name
		}
	}`, &profileResp, client.Var("input", map[string]any{
		"name":            "local-e2e-profile",
		"description":     "Local executor test profile",
		"setupscript":     "echo setup_done",
		"prebuildscript":  "echo prebuild_done",
		"buildScript":     "mkdir -p output && echo 'local-compiled-binary-payload' > output/imix",
		"postbuildscript": "echo postbuild_done",
		"artifactPath":    "output/imix",
	}))
	require.NoError(t, err)
	profileID := profileResp.CreateBuildProfile.ID

	// Setup gRPC
	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(
			builder.NewMTLSAuthInterceptor(caCert, graph),
		),
		grpc.ChainStreamInterceptor(
			builder.NewMTLSStreamAuthInterceptor(caCert, graph),
		),
	)
	localStore := mem.New()
	builderSrv := builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(localStore))
	builderpb.RegisterBuilderServer(grpcSrv, builderSrv)

	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	bufDialer := func(context.Context, string) (net.Conn, error) {
		return lis.Dial()
	}

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(bufDialer),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	// Poll once so builder's lastSeenAt is updated and builder is considered healthy
	claimResp0, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	assert.Empty(t, claimResp0.Tasks)

	// Create a build task via GraphQL mutation
	var taskResp struct {
		CreateBuildTask struct {
			ID string
		}
	}
	err = gqlClient.Post(`mutation createTask($input: CreateBuildTaskInput!) {
		createBuildTask(input: $input) {
			id
		}
	}`, &taskResp, client.Var("input", map[string]any{
		"targetOS":  "PLATFORM_LINUX",
		"profileID": profileID,
	}))
	require.NoError(t, err)

	// Claim the task
	claimResp, err := authClient.ClaimBuildTasks(ctx, &builderpb.ClaimBuildTasksRequest{})
	require.NoError(t, err)
	require.Len(t, claimResp.Tasks, 1)

	task := claimResp.Tasks[0]
	assert.Equal(t, "output/imix", task.ArtifactPath)

	// Execute with LocalExecutor
	exec := executor.NewLocalExecutor()
	outputCh := make(chan string, 64)
	errorCh := make(chan string, 64)

	buildResult, buildErr := exec.Build(ctx, executor.BuildSpec{
		TaskID:          task.Id,
		TargetOS:        task.TargetOs,
		BuildImage:      task.BuildImage,
		BuildScript:     task.BuildScript,
		ArtifactPath:    task.ArtifactPath,
		Env:             task.Env,
		SetupScript:     task.SetupScript,
		PreBuildScript:  task.PreBuildScript,
		PostBuildScript: task.PostBuildScript,
	}, outputCh, errorCh)
	require.NoError(t, buildErr)
	require.NotNil(t, buildResult)
	assert.Equal(t, int64(0), buildResult.ExitCode)
	assert.Equal(t, "imix", buildResult.ArtifactName)
	assert.Equal(t, "local-compiled-binary-payload\n", string(buildResult.Artifact))

	// Stream build output
	stream, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)

	for line := range outputCh {
		require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
			TaskId: task.Id,
			Output: line,
		}))
	}

	require.NoError(t, stream.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   task.Id,
		Finished: true,
	}))

	streamResp, err := stream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, streamResp)

	// Upload artifact
	artifactStream, err := authClient.UploadBuildArtifact(ctx)
	require.NoError(t, err)

	require.NoError(t, artifactStream.Send(&builderpb.UploadBuildArtifactRequest{
		TaskId:       task.Id,
		ArtifactName: buildResult.ArtifactName,
		Chunk:        buildResult.Artifact,
	}))

	artifactResp, err := artifactStream.CloseAndRecv()
	require.NoError(t, err)
	require.NotNil(t, artifactResp)

	// Verify asset in DB
	asset, err := graph.Asset.Get(ctx, int(artifactResp.AssetId))
	require.NoError(t, err)
	assert.Contains(t, asset.Name, "build/linux/bin/imix-local-e2e-profile-")
	assert.Equal(t, buildResult.Artifact, readTestAsset(t, localStore, asset.StorageKey))

	// Verify build task in DB
	bt, err := graph.BuildTask.Get(ctx, int(task.Id))
	require.NoError(t, err)
	assert.False(t, bt.FinishedAt.IsZero())
	assert.Contains(t, bt.Output, "setup_done")
	assert.Contains(t, bt.Output, "prebuild_done")
	assert.Contains(t, bt.Output, "postbuild_done")
	linkedAsset, err := bt.QueryArtifact().Only(ctx)
	require.NoError(t, err)
	assert.Equal(t, asset.ID, linkedAsset.ID)
}

func TestExecutorIntegration_StreamReconnectAndFailureReporting(t *testing.T) {
	ctx := context.Background()

	graph := enttest.OpenTempDB(t)
	defer graph.Close()

	_, caPrivKey, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	caCert, err := builder.CreateCA(caPrivKey)
	require.NoError(t, err)

	gqlClient, upstream := newTestBuilderServer(t, graph, caCert, caPrivKey)
	cfg := enrollTestBuilder(t, ctx, gqlClient, upstream, "linux")

	builders, err := graph.Builder.Query().All(ctx)
	require.NoError(t, err)
	require.Len(t, builders, 1)

	profile := graph.BuildProfile.Create().
		SetName("reconnect-profile").
		SetBuildImage("golang:1.21").
		SetDescription("Stream reconnect profile").
		SaveX(ctx)

	lis := bufconn.Listen(1024 * 1024)
	grpcSrv := grpc.NewServer(
		grpc.ChainUnaryInterceptor(builder.NewMTLSAuthInterceptor(caCert, graph)),
		grpc.ChainStreamInterceptor(builder.NewMTLSStreamAuthInterceptor(caCert, graph)),
	)
	builderpb.RegisterBuilderServer(grpcSrv, builder.New(graph, "dGVzdC1wdWJrZXk=", builder.WithFileStorage(mem.New())))
	go func() {
		if err := grpcSrv.Serve(lis); err != nil {
			t.Logf("gRPC server exited: %v", err)
		}
	}()
	defer grpcSrv.Stop()

	creds, err := builder.NewCredentialsFromConfig(cfg)
	require.NoError(t, err)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return lis.Dial() }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(creds),
	)
	require.NoError(t, err)
	defer conn.Close()

	authClient := builderpb.NewBuilderClient(conn)

	// 1. Mid-build stream drop followed by reconnect preserves output and finishes.
	btSuccess := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("echo ok").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SaveX(ctx)

	stream1, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)
	require.NoError(t, stream1.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: int64(btSuccess.ID),
		Output: "before drop",
	}))
	_, err = stream1.CloseAndRecv()
	require.NoError(t, err)

	stream2, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)
	require.NoError(t, stream2.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: int64(btSuccess.ID),
		Output: "after reconnect",
	}))
	require.NoError(t, stream2.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   int64(btSuccess.ID),
		Finished: true,
		ExitCode: 0,
	}))
	_, err = stream2.CloseAndRecv()
	require.NoError(t, err)

	reloadedSuccess := graph.BuildTask.GetX(ctx, btSuccess.ID)
	assert.Equal(t, "before drop\nafter reconnect", reloadedSuccess.Output)
	assert.False(t, reloadedSuccess.FinishedAt.IsZero())
	require.NotNil(t, reloadedSuccess.ExitCode)
	assert.Equal(t, 0, *reloadedSuccess.ExitCode)

	// 2. Mid-build stream drop followed by error report marks task failed and placeholder asset ERROR.
	placeholder := graph.Asset.Create().
		SetName("build/linux/bin/imix-failed-stream").
		SetStatus("IN_PROGRESS").
		SaveX(ctx)
	btFail := graph.BuildTask.Create().
		SetTargetOs(c2pb.Host_PLATFORM_LINUX).
		SetTargetFormat(builderpb.TargetFormat_TARGET_FORMAT_BIN).
		SetBuildScript("cargo build --release").
		SetProfileID(profile.ID).
		SetProfileAtCreation(snapshotForTest(t, graph, profile)).
		SetBuilderID(builders[0].ID).
		SetArtifact(placeholder).
		SaveX(ctx)

	failStream1, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)
	require.NoError(t, failStream1.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId: int64(btFail.ID),
		Output: "compiling crate",
	}))
	_, err = failStream1.CloseAndRecv()
	require.NoError(t, err)

	failStream2, err := authClient.StreamBuildTaskOutput(ctx)
	require.NoError(t, err)
	require.NoError(t, failStream2.Send(&builderpb.StreamBuildTaskOutputRequest{
		TaskId:   int64(btFail.ID),
		Error:    "build aborted: output stream failed: proxy closed stream",
		Finished: true,
	}))
	_, err = failStream2.CloseAndRecv()
	require.NoError(t, err)

	reloadedFail := graph.BuildTask.GetX(ctx, btFail.ID)
	assert.Equal(t, "compiling crate", reloadedFail.Output)
	assert.Equal(t, "build aborted: output stream failed: proxy closed stream", reloadedFail.Error)
	assert.False(t, reloadedFail.FinishedAt.IsZero())
	require.NotNil(t, reloadedFail.ExitCode)
	assert.Equal(t, -1, *reloadedFail.ExitCode)
	assert.Equal(t, "ERROR", string(graph.Asset.GetX(ctx, placeholder.ID).Status))
}
