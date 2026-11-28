# Ghost Shell — Phase 2: `unkernel` Assets & `<GhostTerminal />` Component

## Goal
Vendor the pinned `unkernel` (`v0.2.0`) browser WASM runtime and Alpine EROFS rootfs into Tavern's standard static wasm directory (`tavern/internal/www/public/wasm/unkernel/`), and build the `<GhostTerminal />` component + adapter that boots Alpine Linux in a single-core (UP) Web Worker with 100% portal-only Wisp networking and an interactive `xterm.js` `kwtty` PTY.

## Strict Constraints
- Do NOT write unit tests — only implement integration tests verifying component contracts (e.g. `<GhostTerminal />` mounting, JSPI unsupported handling, Wisp NetSpec URL construction with no non-portal routes, PTY data/resize/unmount lifecycle).
- Do NOT add code comments unless strictly necessary.
- Do NOT update `README.md`.
- Follow `tavern-developer` UI guidelines (minimalist, reuse existing terminal styling/components, separate logic from styling).
- Follow `AGENTS.md` React guidelines (avoid large ternaries, abstract reusable helpers into utils/hooks).

## Deliverables

### 1. Pinned Asset Fetch Script & Vendored `unkernel` Assets
- Create `tavern/internal/www/scripts/fetch-unkernel-assets.sh` (executable) pinned to `unkernel` version `0.2.0` / release tag `v0.2.0-261127-3b71fa5`, downloading and placing into `tavern/internal/www/public/wasm/unkernel/`:
  - `web.mjs` (from npm `unkernel@0.2.0` `dist/web.mjs`)
  - `_chunks/core.mjs` (from npm `unkernel@0.2.0` `dist/_chunks/core.mjs`)
  - `unkernel.wasm.gz` (from GitHub release `v0.2.0-261127-3b71fa5`)
  - `alpine.erofs` (from GitHub release `v0.2.0-261127-3b71fa5`)
- Run the fetch script so the assets are present in `tavern/internal/www/public/wasm/unkernel/` (committed directly alongside `tavern/internal/www/public/wasm/eldritch_wasm_bg.wasm`).
- Verify `web.mjs` imports `./_chunks/core.mjs` cleanly and does not require any missing chunks for UP non-GL/non-Vulkan boot.

### 2. `unkernel` Browser Loader & Adapter (`tavern/internal/www/src/lib/unkernel-adapter.ts`)
Create a clean TypeScript adapter module (matching the dynamic import pattern in `tavern/internal/www/src/lib/browser-adapter.ts`):
- Loads `/wasm/unkernel/web.mjs` via `import(/* @vite-ignore */ /* webpackIgnore: true */ "/wasm/unkernel/web.mjs")` (so CRA Webpack 5 / TypeScript 4.9.5 does not attempt to bundle or parse it).
- Exports clean TypeScript interfaces (`UnkernelSupportResult`, `UnkernelPty`, `UnkernelInstance`, `GhostBootOptions`, `GhostBootProgress`).
- Helper `buildWispUrl(portalId: number, location?: Location): string`: builds `ws://.../portals/wisp/ws?portal_id=<id>` or `wss://.../portals/wisp/ws?portal_id=<id>` matching `useStreamingTerminal.ts` protocol/host logic (including `REACT_APP_API_ENDPOINT` / dev proxy conventions used elsewhere in `tavern/internal/www`).
- Helper `checkGhostSupport()`: calls `mod.checkSupport()` (verifying WebAssembly, BigInt, JSPI `WebAssembly.Suspending` / `WebAssembly.promising`).
- Helper `createGhostKernel(opts)`: calls `mod.createKernel` with:
  - `worker: true` (single-core UP mode in a Web Worker — no SMP, no COOP/COEP required)
  - `kernel: "/wasm/unkernel/unkernel.wasm.gz"`
  - `distro: "/wasm/unkernel/alpine.erofs"`
  - `memoryMiB: 512` (or configurable override defaulting to `512`)
  - `net: { kind: "net", backend: { kind: "wisp", servers: wispUrl } }` — strictly NO `routes`, NO `fetchRoutes`, NO external Wisp server fallback so 100% of guest traffic routes through the active portal.
  - `onProgress` callback forwarding boot stages cleanly.

### 3. `<GhostTerminal />` Component & Hook
Create:
- `tavern/internal/www/src/pages/shell/hooks/useGhostTerminal.ts`
- `tavern/internal/www/src/pages/shell/components/GhostTerminal.tsx`

Requirements:
- Props aligned with `PtyTerminal.tsx` / `SshTerminal.tsx` (`portalId: number`, `isActive: boolean`, `onStatusChange?: (status: "connecting" | "connected" | "disconnected") => void`, etc.).
- Reuses `@xterm/xterm` + `FitAddon` + matching terminal theme, font, padding, and resize handling (`FitAddon.fit()` on window resize and when `isActive` becomes true).
- Boot & error UX:
  1. Checks JSPI browser support via `checkGhostSupport()`. If unsupported, renders a clear, readable error in the terminal explaining required browsers (Chrome/Edge 137+, Firefox 153+, Safari 27+ with WebAssembly JSPI) and reports `"disconnected"`.
  2. Reports `"connecting"` and prints concise boot progress lines to the terminal (`[*] Loading Ghost Shell runtime...`, `[*] Booting Linux kernel...`, `[*] Mounting Alpine rootfs...`, `[*] Starting shell...`).
  3. On kernel ready, spawns an interactive `kwtty` login PTY: `vm.spawn("/bin/sh", ["-l"], { cols: term.cols, rows: term.rows })`.
  4. Reports `"connected"`, clears/separates boot preamble cleanly, and wires bidirectional PTY I/O:
     - `pty.output` → `term.write(chunk)`
     - `term.onData(data)` → `pty.write(data)`
     - `term.onResize({ cols, rows })` → `pty.resize(cols, rows)`
  5. If the PTY exits (`pty.ended`), writes a clean exit message (`\r\n[*] Ghost Shell exited (code ...)`) and sets status `"disconnected"`.
  6. When `portalId` becomes `0` / falsy after previously being connected (portal closed), displays a concise notice in the terminal (`\r\n\x1b[33m[*] Active portal closed — network disconnected\x1b[0m\r\n`) and sets status `"disconnected"`, keeping the terminal readable (matching SSH behavior).
  7. On component unmount (or StrictMode double-mount cancellation), cancels in-flight boot cleanly, kills the PTY, and calls `vm.stop()` to free the Web Worker and WASM memory.

### 4. Integration Tests
- `tavern/internal/www/src/pages/shell/components/__tests__/GhostTerminal.test.tsx` (using Vitest + React Testing Library, matching existing frontend test patterns):
  - Mocks the dynamic unkernel module loader boundary to test the full `<GhostTerminal />` + `useGhostTerminal` + `unkernel-adapter` contract:
    1. Passes `worker: true`, `/wasm/unkernel/unkernel.wasm.gz`, `/wasm/unkernel/alpine.erofs`, and strictly portal-backed `net: { kind: "net", backend: { kind: "wisp", servers: "ws://.../portals/wisp/ws?portal_id=42" } }` with no `routes` / external URLs.
    2. Spawns `/bin/sh -l` PTY, forwards output to xterm, forwards user keystrokes & resize events to PTY, transitions status `connecting` → `connected`, and calls `vm.stop()` on unmount.
    3. Displays a clear JSPI compatibility message and sets status `disconnected` when `checkSupport()` returns `{ ok: false, problems: [...] }`.
    4. Handles `portalId` transitioning to `0` by updating status to `disconnected` without crashing or unmounting.

## Verification / Outcomes
- `cd tavern/internal/www && npm test -- --run` passes.
- `cd tavern/internal/www && npm run build` succeeds and populates `tavern/internal/www/build/wasm/unkernel/*`.
- `go test ./tavern/internal/www/...` and `go build ./tavern` succeed cleanly.
