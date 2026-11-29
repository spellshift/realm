package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"entgo.io/ent/dialect/sql"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"realm.pub/tavern/internal/auth"
	"realm.pub/tavern/internal/ent"
	"realm.pub/tavern/internal/ent/beacon"
	"realm.pub/tavern/internal/ent/portal"
	"realm.pub/tavern/internal/ent/shell"
	"realm.pub/tavern/internal/ent/shelltask"
	"realm.pub/tavern/internal/ent/user"
	"realm.pub/tavern/internal/logging"
	"realm.pub/tavern/internal/portals/mux"
	"realm.pub/tavern/portals/portalpb"
)

var log = logging.For("shells.ws")

const (
	colorCodeUsername = "\x1b[38;5;104m" // Realm Purple
	colorCodeSuccess  = "\x1b[38;5;35m"  // Spring Green #00af5f
	colorCodeReset    = "\x1b[0m"        // Resets color to default
)

const (
	defaultMaxTaskInputsBuffered         = 1024 * 1024
	defaultMaxTaskOutputsBuffered        = 1024 * 1024
	defaultMaxTaskErrorsBuffered         = 1024
	defaultMaxErrorsBuffered             = 1024
	defaultMaxControlFlowsBuffered       = 1024
	defaultMaxMessageSize          int64 = 1024 * 1024
	defaultPortalPollingInterval         = 1 * time.Second
	defaultOutputPollingInterval         = 1 * time.Second
	defaultKeepAliveInterval             = 1 * time.Second
	defaultWriteWaitTimeout              = 30 * time.Second
	defaultReadWaitTimeout               = 60 * time.Second
)

// A Handler for browser to server shell communication using websockets.
type Handler struct {
	graph *ent.Client
	mux   *mux.Mux

	maxTaskInputsBuffered   int
	maxTaskOutputsBuffered  int
	maxTaskErrorsBuffered   int
	maxErrorsBuffered       int
	maxControlFlowsBuffered int
	maxMessageSize          int64
	portalPollingInterval   time.Duration
	outputPollingInterval   time.Duration
	keepAliveInterval       time.Duration
	writeWaitTimeout        time.Duration
	readWaitTimeout         time.Duration
}

// NewHandler initializes and returns a new handler using the provided ent client and portal mux.
func NewHandler(graph *ent.Client, mux *mux.Mux) *Handler {
	return &Handler{
		graph: graph,
		mux:   mux,

		maxTaskInputsBuffered:   defaultMaxTaskInputsBuffered,
		maxTaskOutputsBuffered:  defaultMaxTaskOutputsBuffered,
		maxTaskErrorsBuffered:   defaultMaxTaskErrorsBuffered,
		maxErrorsBuffered:       defaultMaxErrorsBuffered,
		maxControlFlowsBuffered: defaultMaxControlFlowsBuffered,
		maxMessageSize:          defaultMaxMessageSize,
		portalPollingInterval:   defaultPortalPollingInterval,
		outputPollingInterval:   defaultOutputPollingInterval,
		keepAliveInterval:       defaultKeepAliveInterval,
		writeWaitTimeout:        defaultWriteWaitTimeout,
		readWaitTimeout:         defaultReadWaitTimeout,
	}
}

// ShellSession holds the state for a single websocket connection.
type ShellSession struct {
	mu           sync.Mutex
	activePortal *ent.Portal
}

// ServeHTTP will load prerequisite information and begin a websocket stream to connect to an agent shell.
// The handler supports both non-interactive and interactive modes of operation for the shell.
//
// Interactive Mode
//
//	If an open portal exists for the shell, the handler will leverage the portal mux to publish shell input
//	and receive shell output in real-time. Ent updates are performed out of band to provide low-latency
//	interactivity while maintaining state synchronization.
//
// Non-Interactive Mode
//
//	If no open portal exists for the shell, the handler will leverage ShellTask database ents for communication.
//	Output for these ents is polled, and periodic checks for an open portal are conducted. If an open portal is
//	found, the websocket will automatically switch to Interactive Mode. When the portal closes or if too many errors
//	occur the handler will automatically revert to Non-Interactive Mode and resume polling for open portals.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	reqCtx := r.Context()
	if logging.EntrypointFromContext(reqCtx) == "" {
		reqCtx = logging.WithEntrypoint(reqCtx, "websocket")
	}
	if logging.ClientIPFromContext(reqCtx) == "" {
		clientIP := logging.NormalizeClientIP(
			r.RemoteAddr,
			r.Header.Get("X-Redirected-For"),
			r.Header.Get("X-Forwarded-For"),
		)
		reqCtx = logging.WithClientIP(reqCtx, clientIP)
	}
	reqCtx, _, _ = logging.EnsureTrace(reqCtx)

	// Load Authenticated User
	authUser := auth.UserFromContext(reqCtx)
	if authUser != nil {
		if cur := logging.ActorFromContext(reqCtx); cur.Kind == logging.ActorUnknown || cur.Kind == logging.ActorAnonymous {
			reqCtx = logging.WithActor(reqCtx, logging.Actor{
				Kind:    logging.ActorUser,
				ID:      strconv.Itoa(authUser.ID),
				Name:    authUser.Name,
				IsAdmin: authUser.IsAdmin,
			})
		}
	}
	r = r.WithContext(reqCtx)
	log.DebugContext(reqCtx, "starting new shell session")

	// Load the shell
	sh, err := h.getShellForRequest(r)
	if err != nil && errors.Is(err, ErrShellIDInvalid) {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err != nil && errors.Is(err, ErrShellNotFound) {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	var beaconID, hostID int
	if sh.Edges.Beacon != nil {
		beaconID = sh.Edges.Beacon.ID
		if sh.Edges.Beacon.Edges.Host != nil {
			hostID = sh.Edges.Beacon.Edges.Host.ID
		}
	}
	streamAttrs := []slog.Attr{slog.Int("shell_id", sh.ID)}
	if beaconID > 0 {
		streamAttrs = append(streamAttrs, slog.Int("beacon_id", beaconID))
	}
	if hostID > 0 {
		streamAttrs = append(streamAttrs, slog.Int("host_id", hostID))
	}
	reqCtx = logging.WithStreamAttrs(reqCtx, streamAttrs...)

	// Upgrade to websocket
	log.DebugContext(reqCtx, "new shell websocket connection")
	wsConn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.ErrorContext(reqCtx, "websocket failed to upgrade connection", "error", err)
		http.Error(w, "failed to upgrade to websocket", http.StatusFailedDependency)
		return
	}
	defer wsConn.Close()

	shellAuditArgs := append(
		logging.TargetIntAttrs("shell", sh.ID, ""),
		logging.ShellAttrs(sh.ID, beaconID, hostID)...,
	)
	logging.Audit(reqCtx, "shell", "shell.ws_connected", "operator connected to shell websocket", shellAuditArgs...)
	defer func() {
		disconnectCtx := logging.DetachContext(reqCtx)
		log.DebugContext(disconnectCtx, "websocket shell connection closed")
		logging.Audit(disconnectCtx, "shell", "shell.ws_disconnected", "operator disconnected from shell websocket", shellAuditArgs...)
	}()

	// Configure Websocket Connection
	wsConn.SetReadLimit(h.maxMessageSize)
	wsConn.SetReadDeadline(time.Now().Add(h.readWaitTimeout))
	wsConn.SetPongHandler(func(string) error {
		wsConn.SetReadDeadline(time.Now().Add(h.readWaitTimeout))
		return nil
	})

	// Initialize Synchronization
	ctx, cancel := context.WithCancel(reqCtx)
	var wg sync.WaitGroup
	wsTaskInputCh := make(chan *WebsocketTaskInputMessage, h.maxTaskInputsBuffered)
	wsTaskOutputCh := make(chan *WebsocketTaskOutputMessage, h.maxTaskOutputsBuffered)
	wsTaskOtherStreamCh := make(chan *WebsocketTaskOutputFromOtherStreamMessage, h.maxTaskOutputsBuffered)
	wsTaskErrCh := make(chan *WebsocketTaskErrorMessage, h.maxTaskErrorsBuffered)
	wsErrCh := make(chan *WebsocketErrorMessage, h.maxErrorsBuffered)
	wsControlFlowCh := make(chan *WebsocketControlFlowMessage, h.maxControlFlowsBuffered)
	portalCh := make(chan *ent.Portal, 1)
	streamID := uuid.NewString()

	session := &ShellSession{}

	// Poll for open portals
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		h.pollForOpenPortals(ctx, sh, portalCh, wsErrCh)
	}()

	// Read messages
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		h.readMessagesFromWebsocket(ctx, wsConn, wsTaskInputCh, wsErrCh)
	}()

	// Write messages
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		h.writeMessagesToWebsocket(ctx, wsConn, wsTaskOutputCh, wsTaskOtherStreamCh, wsTaskErrCh, wsErrCh, wsControlFlowCh)
	}()

	// Publish shell input
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		h.writeMessagesFromWebsocket(ctx, session, streamID, sh, wsTaskInputCh, wsControlFlowCh, wsErrCh)
	}()

	// Subscribe / Poll shell output
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		h.writeMessagesFromShell(ctx, session, streamID, sh, portalCh, wsTaskOutputCh, wsTaskOtherStreamCh, wsTaskErrCh, wsControlFlowCh, wsErrCh)
	}()

	// Manage User Presence
	wg.Add(1)
	go func() {
		defer wg.Done()
		h.manageUserPresence(ctx, sh, authUser)
	}()

	wg.Wait()
}

// IsTransientLockError returns true when an error is caused by a transient SQLite lock or busy state.
func IsTransientLockError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "locked") || strings.Contains(msg, "busy")
}

// RetryOnLock executes fn and retries with exponential backoff if a transient database lock error occurs.
func RetryOnLock[T any](ctx context.Context, fn func() (T, error)) (T, error) {
	backoff := 10 * time.Millisecond
	var (
		zero    T
		lastErr error
	)
	for attempt := 0; attempt < 6; attempt++ {
		res, err := fn()
		if err == nil {
			return res, nil
		}
		if !IsTransientLockError(err) {
			return zero, err
		}
		lastErr = err
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(backoff):
			backoff *= 2
			if backoff > 150*time.Millisecond {
				backoff = 150 * time.Millisecond
			}
		}
	}
	return zero, lastErr
}

// getShellForRequest using the shell_id query param.
func (h *Handler) getShellForRequest(r *http.Request) (*ent.Shell, error) {
	// Parse Shell ID
	shellIDStr := r.URL.Query().Get("shell_id")
	if shellIDStr == "" {
		return nil, ErrShellIDInvalid
	}
	shellID, err := strconv.Atoi(shellIDStr)
	if err != nil {
		return nil, ErrShellIDInvalid
	}

	// Load Shell (retry on transient SQLite table locks)
	sh, err := RetryOnLock(r.Context(), func() (*ent.Shell, error) {
		return h.graph.Shell.Query().
			Where(shell.ID(shellID)).
			WithBeacon(func(bq *ent.BeaconQuery) {
				bq.WithHost()
			}).
			Select(shell.FieldClosedAt).
			Only(r.Context())
	})
	if err != nil {
		if ent.IsNotFound(err) {
			return nil, ErrShellNotFound
		}

		log.ErrorContext(r.Context(), "websocket failed to load shell", "error", err, "shell_id", shellID)
		return nil, fmt.Errorf("%s: %w", ErrShellLookupFailed.Error(), err)
	}

	return sh, err
}

// pollForOpenPortals periodically checks for any open portals for the given shell.
func (h *Handler) pollForOpenPortals(ctx context.Context, sh *ent.Shell, portalCh chan<- *ent.Portal, errCh chan<- *WebsocketErrorMessage) {
	// Closure to poll a single time for open portals
	poll := func() {
		p, err := RetryOnLock(ctx, func() (*ent.Portal, error) {
			return h.graph.Portal.Query().
				Where(
					portal.HasBeaconWith(beacon.IDEQ(sh.Edges.Beacon.ID)),
					portal.ClosedAtIsNil(),
				).
				Order(portal.ByCreatedAt(sql.OrderDesc())).
				First(ctx)
		})
		if err != nil && !ent.IsNotFound(err) {
			log.WarnContext(ctx, "failed to query open portals for shell", "error", err)
			return
		}
		portalCh <- p
	}

	// Poll immediately on connection so existing portals upgrade without delay
	poll()

	// Periodically poll for open portals
	timer := time.NewTicker(h.portalPollingInterval)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			poll()
		}
	}
}

// readMessagesFromWebsocket, decode them, and send them to the input channel.
func (h *Handler) readMessagesFromWebsocket(ctx context.Context, conn *websocket.Conn, inputCh chan<- *WebsocketTaskInputMessage, errCh chan<- *WebsocketErrorMessage) {
	for {
		select {
		case <-ctx.Done():
			return
		default:
			// Read Message
			kind, msgData, err := conn.ReadMessage()
			if err != nil {
				if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
					log.ErrorContext(ctx, "shell websocket closed unexpectedly",
						"error", err,
					)
				}
				return
			}
			if kind != websocket.BinaryMessage && kind != websocket.TextMessage {
				continue
			}

			// Decode Message
			var msg WebsocketTaskInputMessage
			if err := json.Unmarshal(msgData, &msg); err != nil {
				errCh <- NewWebsocketErrorMessage(fmt.Errorf("failed to decode message from client: %w", err))
				continue
			}

			// Send Message
			inputCh <- &msg
		}
	}
}

func (h *Handler) writeMessagesToWebsocket(ctx context.Context, conn *websocket.Conn, outputCh <-chan *WebsocketTaskOutputMessage, otherStreamCh <-chan *WebsocketTaskOutputFromOtherStreamMessage, taskErrCh <-chan *WebsocketTaskErrorMessage, errCh <-chan *WebsocketErrorMessage, controlCh <-chan *WebsocketControlFlowMessage) {
	// Keep Alives
	keepAliveTimer := time.NewTicker(h.keepAliveInterval)
	defer keepAliveTimer.Stop()

	// Writes a single json message to the websocket
	writeJSONMessage := func(name string, v any, ok bool) error {
		// Set Deadline
		deadline := time.Now().Add(h.writeWaitTimeout)
		if err := conn.SetWriteDeadline(deadline); err != nil {
			return err
		}

		// Channel closed, cleanup
		if !ok {
			conn.WriteMessage(websocket.CloseMessage, []byte{})
			return fmt.Errorf("%s %w", name, ErrChannelClosed)
		}

		// Marshal message
		data, err := json.Marshal(v)
		if err != nil {
			return fmt.Errorf("failed to marshal message: %w", err)
		}

		// Send Output
		w, err := conn.NextWriter(websocket.TextMessage)
		if err != nil {
			return fmt.Errorf("failed to get writer for websocket: %w", err)
		}
		if _, err := w.Write(data); err != nil {
			return fmt.Errorf("failed to write message: %w", err)
		}
		if err := w.Close(); err != nil {
			return fmt.Errorf("failed to close writer for websocket: %w", err)
		}

		return nil
	}

	// Write messages from channels to the websocket connection
	for {
		select {
		case <-ctx.Done():
			return
		case outputMsg, ok := <-outputCh:
			if err := writeJSONMessage("shell_output", outputMsg, ok); err != nil {
				log.ErrorContext(ctx, "failed to write message to websocket", "channel", "shell_output", "error", err)
				return
			}
		case otherStreamMsg, ok := <-otherStreamCh:
			if err := writeJSONMessage("shell_output_other", otherStreamMsg, ok); err != nil {
				log.ErrorContext(ctx, "failed to write message to websocket", "channel", "shell_output_other", "error", err)
				return
			}
		case taskErrMsg, ok := <-taskErrCh:
			if err := writeJSONMessage("shell_task_errors", taskErrMsg, ok); err != nil {
				log.ErrorContext(ctx, "failed to write message to websocket", "channel", "shell_task_errors", "error", err)
				return
			}
		case errMsg, ok := <-errCh:
			if err := writeJSONMessage("shell_errors", errMsg, ok); err != nil {
				log.ErrorContext(ctx, "failed to write message to websocket", "channel", "shell_errors", "error", err)
				return
			}
		case controlMsg, ok := <-controlCh:
			if err := writeJSONMessage("shell_control", controlMsg, ok); err != nil {
				log.ErrorContext(ctx, "failed to write message to websocket", "channel", "shell_control", "error", err)
				return
			}
		case <-keepAliveTimer.C:
			conn.SetWriteDeadline(time.Now().Add(h.writeWaitTimeout))
			if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				continue
			}
		}
	}
}

// writeMessagesFromWebsocket receives input and control messages and writes them to the db / pubsub. If any errors occur, it writes them to the provided error channel.
func (h *Handler) writeMessagesFromWebsocket(ctx context.Context, session *ShellSession, streamID string, sh *ent.Shell, taskInputCh <-chan *WebsocketTaskInputMessage, controlCh chan<- *WebsocketControlFlowMessage, errCh chan<- *WebsocketErrorMessage) {
	var beaconID, hostID int
	if sh.Edges.Beacon != nil {
		beaconID = sh.Edges.Beacon.ID
		if sh.Edges.Beacon.Edges.Host != nil {
			hostID = sh.Edges.Beacon.Edges.Host.ID
		}
	}

	var sequenceID uint64
	for {
		select {
		case <-ctx.Done():
			return
		case msg, ok := <-taskInputCh:
			if !ok {
				return
			}
			sequenceID++

			// Reject new input if the shell has been closed
			latestShell, shellErr := RetryOnLock(ctx, func() (*ent.Shell, error) {
				return h.graph.Shell.Query().
					Where(shell.ID(sh.ID)).
					Select(shell.FieldClosedAt).
					Only(ctx)
			})
			if shellErr != nil {
				log.ErrorContext(ctx, "failed to verify shell status", "error", shellErr)
				errCh <- NewWebsocketErrorMessage(fmt.Errorf("failed to verify shell status: %w", shellErr))
				continue
			}
			if !latestShell.ClosedAt.IsZero() {
				errCh <- NewWebsocketErrorMessage(fmt.Errorf("shell %d is closed", sh.ID))
				continue
			}

			// Get Creator
			creator := auth.UserFromContext(ctx)
			if creator == nil {
				log.ErrorContext(ctx, "no creator found in context")
				errCh <- NewWebsocketErrorMessage(fmt.Errorf("failed to determine creator for shell task"))
				continue
			}

			// Check for Active Portal before creating task so interactive tasks are marked claimed
			session.mu.Lock()
			activePortal := session.activePortal
			session.mu.Unlock()

			// Create ShellTask
			task, err := RetryOnLock(ctx, func() (*ent.ShellTask, error) {
				taskCreate := h.graph.ShellTask.Create().
					SetShell(sh).
					SetInput(msg.Input).
					SetCreator(creator).
					SetStreamID(streamID).
					SetSequenceID(sequenceID)
				if activePortal != nil {
					now := time.Now()
					taskCreate.SetClaimedAt(now).SetExecStartedAt(now)
				}
				return taskCreate.Save(ctx)
			})

			if err != nil {
				log.ErrorContext(ctx, "failed to create shell task", "error", err)
				errCh <- NewWebsocketErrorMessage(fmt.Errorf("failed to create shell task: %w", err))
				continue
			}

			mode := "queued"
			if activePortal != nil {
				mode = "interactive"
			}
			taskAuditArgs := append(
				logging.TargetIntAttrs("shell_task", task.ID, ""),
				logging.ShellAttrs(sh.ID, beaconID, hostID)...,
			)
			taskAuditArgs = append(
				taskAuditArgs,
				slog.Int("shell_task_id", task.ID),
				slog.String("mode", mode),
				slog.String("command", msg.Input),
			)
			if activePortal != nil {
				taskAuditArgs = append(taskAuditArgs, slog.Int("portal_id", activePortal.ID))
			}
			logging.Audit(ctx, "shell", "shell.task_created", "operator submitted shell task", taskAuditArgs...)

			if activePortal != nil {
				// Publish to Portal
				log.TraceContext(ctx, "publishing to portal", "portal_id", activePortal.ID, "stream_id", streamID, "seq_id", sequenceID)
				mote := &portalpb.Mote{
					StreamId: streamID,
					SeqId:    sequenceID,
					Payload: &portalpb.Mote_Shell{
						Shell: &portalpb.ShellPayload{
							Input:   msg.Input,
							ShellId: int64(sh.ID),
						},
					},
				}
				if err := h.mux.Publish(ctx, h.mux.TopicIn(activePortal.ID), mote); err != nil {
					log.ErrorContext(ctx, "failed to publish shell input mote", "portal_id", activePortal.ID, "error", err)
				}
			} else {
				log.DebugContext(ctx, "no active portal, queuing task", "shell_task_id", task.ID)
				// No Active Portal: Send Control Flow Message
				beaconName := "Unknown"
				if sh.Edges.Beacon != nil {
					beaconName = sh.Edges.Beacon.Name
				}

				controlCh <- &WebsocketControlFlowMessage{
					Kind:    WebsocketMessageKindControlFlow,
					Signal:  WebsocketControlFlowSignalTaskQueued,
					Message: fmt.Sprintf("[*] Task Queued for %s", beaconName),
				}
			}
		}
	}
}

// writeMessagesFromShell receives output and task errors. It receives them from an open portal if it exists, otherwise it polls the db for any new messages.
// It caches output and errors that have already been sent to avoid duplication. If any errors occur, it writes them to the provided error channel.
func (h *Handler) writeMessagesFromShell(ctx context.Context, session *ShellSession, streamID string, sh *ent.Shell, portalCh <-chan *ent.Portal, taskOutputCh chan<- *WebsocketTaskOutputMessage, otherStreamCh chan<- *WebsocketTaskOutputFromOtherStreamMessage, taskErrCh chan<- *WebsocketTaskErrorMessage, controlCh chan<- *WebsocketControlFlowMessage, errCh <-chan *WebsocketErrorMessage) {
	var (
		cleanup     func()
		portalOutCh <-chan *portalpb.Mote
	)

	// Cache of sent task IDs to avoid duplication
	sentTasks := make(map[int]struct{})

	// Polls the DB for any new tasks with output, errors, or finished execution
	pollForShellTasks := func() {
		tasks, err := RetryOnLock(ctx, func() ([]*ent.ShellTask, error) {
			return sh.QueryShellTasks().
				Where(
					shelltask.Or(
						shelltask.OutputNEQ(""),
						shelltask.ErrorNEQ(""),
						shelltask.ExecFinishedAtNotNil(),
					),
				).
				Order(shelltask.ByCreatedAt(sql.OrderAsc())).
				WithCreator().
				All(ctx)
		})

		if err != nil {
			log.ErrorContext(ctx, "failed to poll shell tasks", "error", err)
			return
		}

		for _, task := range tasks {
			if _, sent := sentTasks[task.ID]; sent {
				continue
			}

			if task.Output != "" {
				if task.StreamID == streamID {
					msg := NewWebsocketTaskOutputMessage(task)
					taskOutputCh <- msg
				} else {
					msg := NewWebsocketTaskOutputFromOtherStreamMessage(task)
					creatorName := "Unknown"
					if task.Edges.Creator != nil {
						creatorName = task.Edges.Creator.Name
					}
					msg.Output = fmt.Sprintf("%s[@%s]%s%s[+]%s %s\n%s", colorCodeUsername, creatorName, colorCodeReset, colorCodeSuccess, colorCodeReset, truncateInput(task.Input), msg.Output)
					otherStreamCh <- msg
				}
			} else if task.Error == "" && !task.ExecFinishedAt.IsZero() && task.StreamID == streamID {
				taskOutputCh <- NewWebsocketTaskOutputMessage(task)
			}
			if task.Error != "" {
				msg := NewWebsocketTaskErrorMessage(task)
				taskErrCh <- msg
			}
			sentTasks[task.ID] = struct{}{}
		}
	}

	// Perform an initial poll to get history
	pollForShellTasks()

	pollTimer := time.NewTicker(h.outputPollingInterval)
	defer pollTimer.Stop()
	for {
		select {
		case <-ctx.Done():
			if cleanup != nil {
				cleanup()
			}
			return

		////
		// Interactive Mode (using portals)
		////
		case mote, ok := <-portalOutCh:
			// Handle Portal Closing (channel closed)
			if !ok {
				session.mu.Lock()
				portal := session.activePortal
				session.activePortal = nil
				session.mu.Unlock()

				// Inform browser that we've downgraded
				if portal != nil {
					controlCh <- NewWebsocketPortalDowngradeMessage(portal)
				}

				if cleanup != nil {
					cleanup()
				}
				cleanup = nil
				portalOutCh = nil // Stop receiving from closed channel
				continue
			}

			// Ignore empty motes
			if mote == nil {
				continue
			}

			// Handle CLOSE motes (portal closed via mutation or agent disconnect)
			if bytesPayload := mote.GetBytes(); bytesPayload != nil && bytesPayload.Kind == portalpb.BytesPayloadKind_BYTES_PAYLOAD_KIND_CLOSE && mote.StreamId == "" {
				log.DebugContext(ctx, "received portal close mote, downgrading to non-interactive mode")
				session.mu.Lock()
				portal := session.activePortal
				session.activePortal = nil
				session.mu.Unlock()

				if portal != nil {
					controlCh <- NewWebsocketPortalDowngradeMessage(portal)
				}

				if cleanup != nil {
					cleanup()
				}
				cleanup = nil
				portalOutCh = nil
				continue
			}

			// If stream_id matches, we send standard output
			// We check for shell payload as it indicates output.
			shellPayload := mote.GetShell()
			if shellPayload != nil {
				log.TraceContext(ctx, "received shell output mote from portal", "stream_id", mote.StreamId, "seq_id", mote.SeqId)
				// It's output or completion for a shell task.
				task, err := RetryOnLock(ctx, func() (*ent.ShellTask, error) {
					return h.graph.ShellTask.Query().
						Where(
							shelltask.StreamID(mote.StreamId),
							shelltask.SequenceID(mote.SeqId),
						).
						WithCreator().
						First(ctx)
				})

				if err != nil {
					log.DebugContext(ctx, "failed to find shell task for mote", "stream_id", mote.StreamId, "seq_id", mote.SeqId)
					continue
				}

				// Persist interactive output/error and execution finish timestamp to DB
				updatedTask, err := RetryOnLock(ctx, func() (*ent.ShellTask, error) {
					update := task.Update().SetExecFinishedAt(time.Now())
					if shellPayload.Output != "" {
						update.SetOutput(task.Output + shellPayload.Output)
					}
					if shellPayload.Error != "" {
						update.SetError(task.Error + shellPayload.Error)
					}
					return update.Save(ctx)
				})
				if err == nil {
					updatedTask.Edges = task.Edges
					task = updatedTask
				}

				if mote.StreamId == streamID {
					// Local stream output
					if shellPayload.Output != "" || shellPayload.Error == "" {
						outputMsg := NewWebsocketTaskOutputMessage(task)
						outputMsg.Output = shellPayload.Output // Use real-time chunk
						if _, sent := sentTasks[task.ID]; !sent || shellPayload.Output != "" {
							sentTasks[task.ID] = struct{}{}
							taskOutputCh <- outputMsg
						}
					}
					if shellPayload.Error != "" {
						errMsg := NewWebsocketTaskErrorMessage(task)
						errMsg.Error = shellPayload.Error // Use real-time chunk
						sentTasks[task.ID] = struct{}{}
						taskErrCh <- errMsg
					}
				} else {
					// Other stream output
					if shellPayload.Output != "" || shellPayload.Error != "" {
						var payloadData string
						if shellPayload.Output != "" {
							payloadData = shellPayload.Output
						} else {
							payloadData = shellPayload.Error
						}

						if _, sent := sentTasks[task.ID]; !sent {
							otherStreamMsg := NewWebsocketTaskOutputFromOtherStreamMessage(task)
							// Custom formatting
							creatorName := "Unknown"
							if task.Edges.Creator != nil {
								creatorName = task.Edges.Creator.Name
							}

							otherStreamMsg.Output = fmt.Sprintf("\x1b[34m[@%s]\x1b[0m[+] %s\n", creatorName, truncateInput(task.Input))
							otherStreamMsg.Output += payloadData

							otherStreamCh <- otherStreamMsg
							sentTasks[task.ID] = struct{}{}
						} else {
							// Already sent header. Send additional data.
							otherStreamMsg := NewWebsocketTaskOutputFromOtherStreamMessage(task)
							otherStreamMsg.Output = payloadData
							otherStreamCh <- otherStreamMsg
						}
					}
				}
			}

		////
		// Non-Interactive Mode (using db-polling)
		////
		case <-pollTimer.C:
			// Don't poll the DB if we have an active portal
			session.mu.Lock()
			hasActivePortal := session.activePortal != nil
			session.mu.Unlock()

			if hasActivePortal {
				continue
			}
			pollForShellTasks()

		////
		// Portal Upgrades
		////
		case p, ok := <-portalCh:
			// Portal polling channel has closed, exit gracefully
			if !ok {
				return
			}
			if p == nil {
				// No open portal found. If we still have an active portal, it means
				// the portal was closed (e.g. closed_at was set) but we missed the
				// CLOSE mote. Downgrade as a safety net.
				session.mu.Lock()
				portal := session.activePortal
				if portal != nil {
					session.activePortal = nil
				}
				session.mu.Unlock()

				if portal != nil {
					log.DebugContext(ctx, "portal poll detected closed portal, downgrading to non-interactive mode", "portal_id", portal.ID)
					controlCh <- NewWebsocketPortalDowngradeMessage(portal)
					if cleanup != nil {
						cleanup()
					}
					cleanup = nil
					portalOutCh = nil
				}
				continue
			}

			session.mu.Lock()
			currentPortal := session.activePortal
			session.mu.Unlock()
			if currentPortal != nil && currentPortal.ID == p.ID {
				continue
			}
			if cleanup != nil {
				cleanup()
				cleanup = nil
			}

			// Flush any shell tasks that finished right before or during portal creation
			pollForShellTasks()

			// Open Portal
			portalCleanup, err := h.mux.OpenPortal(ctx, p.ID)
			if err != nil {
				log.ErrorContext(ctx, "shell failed to upgrade with portal", "error", err, "portal_id", p.ID)
				continue
			}

			// Reconfigure to use portal
			var subCleanup func()
			portalOutCh, subCleanup = h.mux.Subscribe(h.mux.TopicOut(p.ID))

			// Chain cleanups
			cleanup = func() {
				if subCleanup != nil {
					subCleanup()
				}
				if portalCleanup != nil {
					portalCleanup()
				}
			}

			session.mu.Lock()
			session.activePortal = p
			session.mu.Unlock()

			log.DebugContext(ctx, "upgraded shell session to interactive portal", "portal_id", p.ID)

			// Inform browser that we've upgraded
			controlCh <- NewWebsocketPortalUpgradeMessage(p)
		}

	}
}

func truncateInput(input string) string {
	input = truncateShellMacro(input)
	const maxLength = 64
	if len(input) > maxLength {
		return input[:maxLength] + "..."
	}
	return input
}

// truncateShellMacro removes the macro wrapper added in eldritch to make shell output more readable in the frontend.
// This is needed because the macro adds a lot of boilerplate that clutters the input display in the frontend.
// See expand_macros() in eldritch-wasm/src/browser.rs for how we do this macro.
func truncateShellMacro(input string) string {
	expandedMacroPrefix := "for _nonomacroclowntown in range(1):\n\t_nonomacroclowntown = "
	expandedMacroSuffix := "print(_nonomacroclowntown['stdout']);print(_nonomacroclowntown['stderr'])\n"
	input = strings.TrimPrefix(input, expandedMacroPrefix)
	input = strings.TrimSuffix(input, expandedMacroSuffix)
	return input
}

// manageUserPresence tracks the active user on the shell.
func (h *Handler) manageUserPresence(ctx context.Context, sh *ent.Shell, u *ent.User) {
	if u == nil {
		return
	}

	added := false

	// Helper to add user
	addUser := func() {
		exists, err := RetryOnLock(ctx, func() (bool, error) {
			return sh.QueryActiveUsers().Where(user.ID(u.ID)).Exist(ctx)
		})
		if err != nil {
			log.ErrorContext(ctx, "failed to check active user presence", "error", err)
			return
		}
		if !exists {
			_, err := RetryOnLock(ctx, func() (struct{}, error) {
				return struct{}{}, sh.Update().AddActiveUsers(u).Exec(ctx)
			})
			if err != nil {
				log.ErrorContext(ctx, "failed to add active user", "error", err)
				return
			}
		}
		added = true
	}

	// Remove on exit if added
	defer func() {
		if !added {
			return
		}
		// Detach from canceled parent context while preserving trace and stream metadata
		cleanupCtx, cancel := context.WithTimeout(logging.DetachContext(ctx), 5*time.Second)
		defer cancel()
		_, err := RetryOnLock(cleanupCtx, func() (struct{}, error) {
			return struct{}{}, sh.Update().RemoveActiveUsers(u).Exec(cleanupCtx)
		})
		if err != nil {
			log.ErrorContext(cleanupCtx, "failed to remove active user", "error", err)
		}
	}()

	// Stagger the initial active-user write slightly so initial portal/history reads
	// complete without table-lock contention and short-lived ghost sockets skip DB writes.
	select {
	case <-ctx.Done():
		return
	case <-time.After(40 * time.Millisecond):
		addUser()
	}

	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			addUser()
		}
	}
}
