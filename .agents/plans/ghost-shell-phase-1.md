# Ghost Shell — Phase 1: Tavern Wisp v1 Portal Bridge & Static Range Serving

## Goal
Build the Tavern backend foundation for Ghost Shell:
1. Implement a **Wisp v1 WebSocket-to-Portal bridge** (`/portals/wisp/ws`) that multiplexes TCP & UDP streams strictly through an active Realm portal (`PORTAL_IN_<id>` / `PORTAL_OUT_<id>`).
2. Upgrade Tavern's embedded static file handler (`tavern/internal/www/http.go`) to support HTTP `Range` requests (`206 Partial Content`, `Accept-Ranges: bytes`) and `.mjs` / `.erofs` / `.gz` MIME types needed to serve `unkernel` assets.
3. Update `.agents/skills/working-with-portals/SKILL.md` per its self-updating contract.

## Strict Constraints
- Do NOT write unit tests — only implement integration tests verifying component contracts (WebSocket Wisp client ↔ Tavern HTTP/WS handler ↔ `mux.Mux` ↔ mock agent; and HTTP `Range` requests against `www.Handler`).
- Do NOT add code comments unless strictly necessary.
- Do NOT update `README.md`.
- Do NOT modify `implants/imix/` (the UDP close leak is tracked separately in a GitHub issue).
- Prefer line-of-sight Go coding (early returns, low nesting).

## Deliverables

### 1. Tavern Wisp v1 Portal Bridge (`tavern/internal/portals/wisp/`)
Create package `wisp` under `tavern/internal/portals/wisp/` and register `/portals/wisp/ws` in `tavern/app.go` with standard Tavern authentication (`AllowUnauthenticated: false`, `AllowUnactivated: false`), right alongside `/portals/ssh/ws` and `/portals/pty/ws`.

#### Portal Resolution & Auth (Align with SSH)
Match `tavern/internal/portals/ssh/websocket.go` behavior:
- Require authenticated & activated user (enforced by `tavernhttp.Endpoint`).
- Parse `portal_id` query parameter (`strconv.Atoi`).
- Look up `ent.Portal` in the database; if not found, close/reject cleanly.
- If the requested portal is closed (`!p.ClosedAt.IsZero()`), check the portal's beacon for its newest open portal (`ClosedAtIsNil()`, ordered by `Desc(portal.FieldID)`), auto-upgrading to it if one exists (exactly matching `ssh/websocket.go:546-563`). If none is open, close/reject cleanly.

#### Wisp v1 Wire Protocol (Binary WebSocket Frames, Little-Endian)
Header on every packet: `1 byte type` + `4 bytes uint32 LE stream_id`.
- **`0x03 CONTINUE` (Server → Client)**:
  - Payload: `4 bytes uint32 LE buffer_remaining`.
  - Immediately upon WebSocket upgrade and portal subscription, send initial handshake: `type=0x03`, `stream_id=0`, `buffer_remaining=128` (initial TCP packet credit per stream).
  - For each active TCP stream, track consumed client `DATA` packets and replenish credits by sending `0x03 CONTINUE` (`stream_id = wispStreamID`, `buffer_remaining = 128`) once half the credit window (e.g. `64` packets) has been forwarded to the portal.
  - UDP streams do NOT use `CONTINUE`.
- **`0x01 CONNECT` (Client → Server)**:
  - Payload: `1 byte stream_type` (`0x01` = TCP, `0x02` = UDP) + `2 bytes uint16 LE dst_port` + `UTF-8 dst_addr`.
  - Reject invalid `stream_id == 0`, duplicate active `stream_id`, malformed payload, or unknown `stream_type` by sending `0x04 CLOSE` with reason `0x41` (invalid info).
  - Allocate a fresh UUID v4 `portalStreamID` (NEVER reuse Wisp's numeric `stream_id` directly — follow `working-with-portals` stream ID decoupling!) with an independent 0-based `seq_id` sequencer (`0, 1, 2, ...`) and an inbound `stream.OrderedReader` (or ordered sequence reader).
  - **TCP (`0x01`)**: Publish an initial `TCPPayload{Data: nil, DstAddr: host, DstPort: port}` mote (`seq_id = 0`) onto `mux.TopicIn(portalID)` so `imix` immediately dials `host:port`.
  - **UDP (`0x02`)**: Record the stream target `(host, port)` and wait for `0x02 DATA` datagrams (or if initial datagram arrives, publish `UDPPayload{Data: payload, DstAddr: host, DstPort: port}`).
- **`0x02 DATA` (Bidirectional)**:
  - Client → Server: Look up active stream by `wispStreamID`.
    - TCP: Publish `TCPPayload{Data: payload, DstAddr: host, DstPort: port}` with next monotonic `seq_id` onto `mux.TopicIn(portalID)`. Replenish `CONTINUE` credit as needed.
    - UDP: Publish `UDPPayload{Data: payload, DstAddr: host, DstPort: port}` with next monotonic `seq_id` onto `mux.TopicIn(portalID)`.
  - Server → Client: From `mux.TopicOut(portalID)`, match incoming motes by `portalStreamID` (ignoring motes belonging to other sessions). Process through per-stream `OrderedReader` so packets arrive in order:
    - `TCPPayload`: Send `0x02 DATA` (`stream_id = wispStreamID`, payload = `tcp.Data`). Split into chunks <= 64 KiB if larger.
    - `UDPPayload`: Send `0x02 DATA` (`stream_id = wispStreamID`, payload = `udp.Data`).
- **`0x04 CLOSE` (Bidirectional)**:
  - Payload: `1 byte reason`.
  - Client → Server: Remove stream from maps, publish per-stream `BytesPayload{Kind: BYTES_PAYLOAD_KIND_CLOSE}` with `stream_id = portalStreamID` and next monotonic `seq_id` onto `mux.TopicIn(portalID)`.
  - Server → Client (on agent `BYTES_PAYLOAD_KIND_CLOSE` with `stream_id == portalStreamID`): Remove stream, map error payload text to Wisp close reason:
    - Empty or `"EOF"` → `0x02` (normal closure)
    - Contains `"timeout"` → `0x43` (connect timed out)
    - Contains `"refused"` → `0x44` (connection refused)
    - Contains `"unreachable"` → `0x42` (host unreachable)
    - Other → `0x03` (network error)
    Send `0x04 CLOSE` with `stream_id = wispStreamID` and mapped reason.
- **Global Portal Closure (`BYTES_PAYLOAD_KIND_CLOSE` with `stream_id == ""`)**:
  - CRITICAL: Always check `mote.StreamId == ""` before treating `CLOSE` as global portal shutdown!
  - On global portal close, notify all active Wisp streams with `0x04 CLOSE` (`reason = 0x03`) and close the WebSocket cleanly.
- **WebSocket Cleanup & Concurrency**:
  - Serialize all WebSocket writes with a mutex or single writer goroutine (gorilla/websocket does not allow concurrent writes).
  - On WebSocket disconnect/error, cancel context, send per-stream `BYTES_PAYLOAD_KIND_CLOSE` for all remaining open streams, unsubscribe from `PORTAL_OUT_<id>`, and exit all goroutines cleanly.

### 2. Static Asset Range & MIME Serving (`tavern/internal/www/http.go`)
Update `tavern/internal/www/http.go`:
- Serve matched embedded files using `http.ServeContent(w, r, path, time.Time{}, bytes.NewReader(content))` so HTTP `Range` (`206 Partial Content`, `Accept-Ranges: bytes`) works natively for `.erofs` images.
- Set explicit `Content-Type` headers before `http.ServeContent`:
  - `.css` → `text/css`
  - `.js`, `.mjs` → `application/javascript`
  - `.wasm` → `application/wasm`
  - `.erofs`, `.wasm.gz` → `application/octet-stream` (do NOT set `Content-Encoding: gzip` on `.wasm.gz` because `unkernel` auto-detects gzip magic and streams through `DecompressionStream`).
- Preserve existing SPA `build/index.html` fallback behavior when a path is not found in `Content` (and do not return `index.html` for directory entries).

### 3. Update `working-with-portals` Skill
Update `.agents/skills/working-with-portals/SKILL.md` to document the new Wisp v1 portal WebSocket adapter (`/portals/wisp/ws`, stream ID decoupling, TCP/UDP mapping, global vs per-stream close handling).

### 4. Integration Tests
- `tavern/internal/portals/wisp/websocket_integration_test.go`:
  - Uses real `httptest.NewServer`, real `enttest` DB, real `mux.New()`, real `gorilla/websocket` dialer, and an in-memory mock agent subscribed to `PORTAL_IN_<id>` publishing to `PORTAL_OUT_<id>`.
  - Verifies:
    1. Initial `0x03 CONTINUE` (`stream_id = 0`) handshake received on connect.
    2. TCP `CONNECT` → empty initial `TCPPayload` reaches agent → bidirectional `DATA` round-trip with monotonic `seq_id` → credit replenishment `CONTINUE` after >64 packets → client `CLOSE` sends per-stream `BYTES_PAYLOAD_KIND_CLOSE` to agent.
    3. Agent error `CLOSE` motes (`"connection refused"`, `"tcp connect timeout"`, `"EOF"`) map to Wisp `0x44`, `0x43`, `0x02` without closing other active streams or the WebSocket.
    4. UDP `CONNECT` + `DATA` round-trip through `UDPPayload` motes.
    5. Global portal `CLOSE` (`stream_id == ""`) tears down the WebSocket cleanly.
    6. Closed `portal_id` auto-upgrades to beacon's newest open portal; nonexistent or unopenable portal fails cleanly; unauthenticated request returns `401`.
- `tavern/internal/www/http_test.go` (or integration test in `tavern/internal/www/`):
  - Verifies `Range: bytes=0-15` returns `206 Partial Content` with exact 16 bytes and `Accept-Ranges: bytes`, and SPA fallback still serves `index.html`.

## Verification / Outcomes
- `go test -race -v ./tavern/internal/portals/wisp/... ./tavern/internal/www/...` passes.
- `go test ./tavern/...` passes with zero regressions.
- `go build ./tavern` succeeds cleanly.
