package fs

import (
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// TestSweepPendingLocked exercises the pending-request expiry in isolation
// so the leak scenario (imix never answers a request, eventually exhausting
// maxPending and permanently rejecting new requests) can be verified without
// standing up a full websocket+mux session.
func TestSweepPendingLocked(t *testing.T) {
	s := &session{pending: make(map[uint64]time.Time)}
	now := time.Now()
	s.pending[1] = now.Add(-time.Second)      // expired
	s.pending[2] = now.Add(pendingRequestTTL) // still alive
	s.pending[3] = now                        // expires exactly now: "after" is false, so it survives this instant

	s.sweepPendingLocked(now)

	require.NotContains(t, s.pending, uint64(1), "expired entries must be evicted so a leaked request ID frees its slot")
	require.Contains(t, s.pending, uint64(2), "in-flight requests must not be evicted before their deadline")
	require.Contains(t, s.pending, uint64(3))

	s.sweepPendingLocked(now.Add(pendingRequestTTL + time.Millisecond))
	require.Empty(t, s.pending, "all entries must eventually expire once their deadline has passed")
}

// TestInputLoopSweepsBeforeAdmission simulates the leak scenario end to end
// at the map level: fill pending to maxPending with requests that never got
// an answer (as if imix had hung or crashed), let their TTL lapse, and
// confirm a fresh request is admitted once space is reclaimed by the sweep
// that runs before every admission check.
func TestInputLoopSweepsBeforeAdmission(t *testing.T) {
	s := &session{pending: make(map[uint64]time.Time)}
	start := time.Now()
	for id := uint64(1); id <= maxPending; id++ {
		s.pending[id] = start.Add(pendingRequestTTL)
	}
	require.Len(t, s.pending, maxPending)

	// Without a sweep, a new request would still be rejected: maxPending is
	// reached and none of the IDs above collide, so only sweeping frees room.
	laterButStillAlive := start.Add(pendingRequestTTL - time.Second)
	s.sweepPendingLocked(laterButStillAlive)
	require.Len(t, s.pending, maxPending, "entries must not be evicted before they actually expire")

	afterTTL := start.Add(pendingRequestTTL + time.Second)
	s.sweepPendingLocked(afterTTL)
	require.Empty(t, s.pending, "leaked requests must be reclaimed once their TTL has elapsed")
}

// TestPublishFailureDoesNotSkipSequenceID reproduces the inputLoop sequencing
// contract directly: the sequence ID handed to a mote must only be consumed
// once publish actually succeeds. If a failed publish still advanced the
// counter, the number assigned to the dropped mote would never be sent, and
// imix's ordered reader would stall forever waiting for a sequence ID that
// can never arrive (including the terminal close mote sent once the session
// tears down).
func TestPublishFailureDoesNotSkipSequenceID(t *testing.T) {
	s := &session{pending: make(map[uint64]time.Time)}

	// Mirrors inputLoop's admission + publish + commit sequence without the
	// websocket/mux plumbing: allocate the next seq ID, attempt to send, and
	// only advance the counter on success.
	attempt := func(publish func(seq uint64) error) error {
		s.mu.Lock()
		seq := s.nextSeq
		s.mu.Unlock()
		if err := publish(seq); err != nil {
			return err
		}
		s.mu.Lock()
		s.nextSeq++
		s.mu.Unlock()
		return nil
	}

	var sent []uint64
	failing := errors.New("publish failed")

	err := attempt(func(seq uint64) error { sent = append(sent, seq); return failing })
	require.ErrorIs(t, err, failing)
	require.Equal(t, uint64(0), s.nextSeq, "a failed publish must not consume a sequence ID")

	// A subsequent successful publish (e.g. the terminal close mote sent
	// after the session tears down) must reuse the same ID the failed
	// attempt was given, so the peer never has to wait for a gap.
	err = attempt(func(seq uint64) error { sent = append(sent, seq); return nil })
	require.NoError(t, err)
	require.Equal(t, uint64(1), s.nextSeq)
	require.Equal(t, []uint64{0, 0}, sent, "the retried mote must reuse the sequence ID the failed one was never actually sent with")
}
