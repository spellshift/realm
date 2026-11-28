# Ghost Shell — Phase 3: Shell Page Integration (`ShellHeader`, `ShellPivotsDrawer`, `ghost()`) & Full E2E Verification

## Goal
Wire Ghost Shell into Realm's Shell page alongside SSH and PTY, rebuild Tavern's embedded frontend bundle, and verify the complete stack end-to-end with real Tavern, real Imix, real Portal, Wisp v1 TCP/UDP tunneling, HTTP Range asset serving, and UI shell tab integration.

## Strict Constraints
- Do NOT write unit tests — only implement integration and E2E tests verifying the end-to-end contract.
- Do NOT add code comments unless strictly necessary.
- Do NOT update `README.md`.
- Follow `tavern-developer` UI guidelines (minimalist, preserve button order, reuse existing components and styling, avoid unnecessary labels/colors).
- Align Ghost Shell tab lifecycle and portal disconnect behavior with existing SSH/PTY tab behavior.

## Deliverables

### 1. Shell Page Tab Integration (`tavern/internal/www/src/pages/shell/index.tsx`)
- Support `tab.type === "ghost"` in `portalTabs`:
  - Launchable via `handleOpenPortalTab("ghost", "Ghost", undefined, true)` (allows multiple independent Ghost Shell tabs, reuses existing `portalTabs` ID generation, custom tab renaming via `TabContextMenu`/double-click, and standard close via `handleClosePortalTab` — no DB `ShellPivot` created).
  - Render `<GhostTerminal />` inside the tab's `<TabPanel>` (avoiding nested large ternaries; extract a clean helper/component if needed per `AGENTS.md`).
  - Keep mounted Ghost Shell tabs alive in the DOM even if `portalId` later becomes `null` (so the operator sees the terminal & disconnected state rather than losing the panel, matching SSH's closed-tab behavior) while passing `portalId={portalId || 0}` and `onStatusChange`.
  - Render a consistent tab icon/label and status indicator matching SSH/PTY tabs.

### 2. UI Launch Controls (`ShellHeader.tsx` & `ShellPivotsDrawer.tsx`)
- `tavern/internal/www/src/pages/shell/components/ShellHeader.tsx`:
  - Add a "Ghost Shell" action alongside Open PTY / Open SSH (disabled when no portal is active, matching PTY/SSH enablement).
- `tavern/internal/www/src/pages/shell/components/ShellPivotsDrawer.tsx`:
  - Add a "Ghost Shell" launch action alongside Open PTY / Open SSH (preserving consistent button ordering and styling).
- Ensure any tooltips / disabled reasons match existing PTY/SSH portal-required messaging.

### 3. `ghost()` Eldritch Meta-Command (`useShellTerminal.ts`)
- In `tavern/internal/www/src/pages/shell/hooks/useShellTerminal.ts`:
  - Intercept `ghost()` in both the interactive Enter handler and `executeCode` (before sending to `BrowserRepl` / backend, avoiding `wasm-pack` rebuilds).
  - Match `pty()`/`ssh()` behavior:
    - If `!portalIdRef.current`, print a red error to xterm matching `pty()` (e.g. requiring an active portal).
    - Otherwise call `onOpenPortalTabRef.current?.("ghost", "Ghost")`, print a concise confirmation line, and record command history cleanly without submitting to the agent.
  - Add `ghost()` to any client-side help text / command suggestions where `pty()` and `ssh(...)` are listed.

### 4. Production Frontend Build
- Run `cd tavern/internal/www && npm run build` so `tavern/internal/www/build/` includes the updated UI and `build/wasm/unkernel/*` assets embedded into Tavern.

### 5. Full E2E & Integration Verification
- **Go E2E Test (`tests/e2e/pivot_wisp_e2e_test.go`)**:
  - Follows the same real-process harness pattern as `tests/e2e/pivot_ssh_e2e_test.go` (or real Tavern HTTP/gRPC server + real `imix` binary + active portal):
    1. Boots Tavern + `imix`, creates a shell & active portal.
    2. Connects a real Wisp v1 WebSocket client to `/portals/wisp/ws?portal_id=<id>` with Tavern auth.
    3. Opens a Wisp TCP stream through the portal to a local TCP echo server and verifies bidirectional payload integrity + clean close.
    4. Opens a Wisp UDP stream through the portal to a local UDP echo server and verifies bidirectional datagram round-trip.
    5. Verifies HTTP `Range: bytes=0-63` requests against Tavern's `/wasm/unkernel/alpine.erofs` return `206 Partial Content` and `/wasm/unkernel/web.mjs` returns `200 OK` with `application/javascript`.
    6. Closes the portal and verifies the Wisp WebSocket closes cleanly.
- **Frontend Integration Test**:
  - Verify invoking `ghost()` in the Eldritch shell (with active portal vs without active portal) and clicking the Ghost Shell button in `ShellHeader` opens/renders the Ghost Shell tab and closing it unmounts the terminal cleanly.

## Verification / Outcomes
- `cd tavern/internal/www && npm test -- --run` passes.
- `cd tavern/internal/www && npm run build` passes.
- `go test ./tavern/...` passes.
- `go test -v -timeout 120s ./tests/e2e/pivot_wisp_e2e_test.go` passes.
- `go build ./tavern` succeeds cleanly.
