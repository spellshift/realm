package stream

import (
	"context"
	"fmt"
	"math/rand"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gocloud.dev/pubsub"
	_ "gocloud.dev/pubsub/mempubsub"
)

func newTopicName(base string) string {
	return fmt.Sprintf("mem://%s-%d", base, rand.Int())
}

func TestStream_SendMessage(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	topicName := newTopicName("stream-test-send")
	topic, err := pubsub.OpenTopic(ctx, topicName)
	require.NoError(t, err)
	defer topic.Shutdown(ctx)
	sub, err := pubsub.OpenSubscription(ctx, topicName)
	require.NoError(t, err)
	defer sub.Shutdown(ctx)

	mux := NewMux(topic, sub)
	stream := New("test-stream")

	// Send a message
	err = stream.SendMessage(ctx, &pubsub.Message{Body: []byte("test message")}, mux)
	require.NoError(t, err)

	// Receive the message from the subscription to verify
	msg, err := sub.Receive(ctx)
	require.NoError(t, err)
	assert.Equal(t, "test message", string(msg.Body))
	assert.Equal(t, "test-stream", msg.Metadata["id"])
	msg.Ack()
}

func TestStream_MessageOrdering(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	stream := New("ordering-stream")
	go func() {
		// Send 0 first to anchor the stream
		stream.processOneMessage(ctx, &pubsub.Message{
			Body: []byte("message 0"),
			Metadata: map[string]string{
				"id":               "ordering-stream",
				metadataOrderKey:   "test-key",
				metadataOrderIndex: "0",
			},
		})
		// Then send 2 (buffered)
		stream.processOneMessage(ctx, &pubsub.Message{
			Body: []byte("message 2"),
			Metadata: map[string]string{
				"id":               "ordering-stream",
				metadataOrderKey:   "test-key",
				metadataOrderIndex: "2",
			},
		})
		// Then send 1 (fills gap)
		stream.processOneMessage(ctx, &pubsub.Message{
			Body: []byte("message 1"),
			Metadata: map[string]string{
				"id":               "ordering-stream",
				metadataOrderKey:   "test-key",
				metadataOrderIndex: "1",
			},
		})
	}()

	// Expect to receive messages in order
	for i := 0; i < 3; i++ {
		select {
		case msg := <-stream.Messages():
			expectedBody := fmt.Sprintf("message %d", i)
			assert.Equal(t, expectedBody, string(msg.Body))
		case <-time.After(1 * time.Second):
			t.Fatalf("timed out waiting for message %d", i)
		}
	}
}

func TestStream_LateJoin(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	stream := New("late-join-stream")
	go func() {
		// Simulate joining late: receive message 10 first
		stream.processOneMessage(ctx, &pubsub.Message{
			Body: []byte("message 10"),
			Metadata: map[string]string{
				"id":               "late-join-stream",
				metadataOrderKey:   "test-key",
				metadataOrderIndex: "10",
			},
		})
	}()

	select {
	case msg := <-stream.Messages():
		assert.Equal(t, "message 10", string(msg.Body))
	case <-ctx.Done():
		t.Fatal("timed out waiting for message 10 (late join failed)")
	}
}

func TestStream_Close(t *testing.T) {
	t.Parallel()
	stream := New("closable-stream")
	go func() {
		time.Sleep(10 * time.Millisecond)
		stream.Close()
	}()

	_, ok := <-stream.Messages()
	assert.False(t, ok, "channel should be closed")
}

// TestMuxStopsOnPermanentError ensures a permanently failed subscription causes
// Start to return the error promptly instead of spinning in a tight retry loop.
func TestMuxStopsOnPermanentError(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	topicName := newTopicName("mux-permanent-err")
	topic, err := pubsub.OpenTopic(ctx, topicName)
	require.NoError(t, err)
	defer topic.Shutdown(context.Background())

	sub, err := pubsub.OpenSubscription(ctx, topicName)
	require.NoError(t, err)

	mux := NewMux(topic, sub)
	done := make(chan error, 1)
	go func() { done <- mux.Start(ctx) }()

	// Shutting down the subscription makes Receive return a permanent error.
	require.NoError(t, sub.Shutdown(ctx))

	select {
	case err := <-done:
		require.Error(t, err)
		assert.NotErrorIs(t, err, context.DeadlineExceeded)
	case <-time.After(2 * time.Second):
		t.Fatal("mux.Start did not exit after permanent subscription error")
	}
}
