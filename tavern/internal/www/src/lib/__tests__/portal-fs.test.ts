import { describe, expect, it, vi } from "vitest";
import { FS_NINEP_REQUEST_TIMEOUT_MS, FS_OPERATION_DEADLINE_MS, PortalFsClient, PortalHostFs, convertMetadata } from "../portal-fs";

class Socket extends EventTarget {
    sent: Record<string, unknown>[] = [];
    closed = false;
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() { this.closed = true; }
    message(frame: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); }
    disconnect() { this.dispatchEvent(new Event("close")); }
}
const meta = (type = "REGULAR") => ({ type, size: "4", mode: 0o100644, uid: 1000, gid: 1001, inode: "9007199254740993", nlink: "2", dev: "64769", mtimeSec: "10", mtimeNsec: 500000000, atimeSec: "11", atimeNsec: 0, ctimeSec: "12", ctimeNsec: 0 });
function setup(timeoutMs = 100) {
    const socket = new Socket();
    const client = new PortalFsClient(4, { socketFactory: () => socket as unknown as WebSocket, location: { protocol: "https:", host: "example.test" }, timeoutMs });
    socket.message({ type: "hello", portalId: "5" });
    return { socket, client, fs: new PortalHostFs(client) };
}
function success(requestId: string, extra: Record<string, unknown>) { return { requestId, error: "UNSPECIFIED", nextOffset: "0", eof: true, ...extra }; }

describe("portal FS bridge contract", () => {
    it("waits for actual portal hello and correlates concurrent binary reads", async () => {
        const { socket, client } = setup();
        expect(await client.ready).toBe("5");
        const first = client.request("READ", "/a", BigInt(0), 4);
        const second = client.request("READ", "/b", BigInt(4), 4);
        await Promise.resolve();
        expect(socket.sent.map(x => x.requestId)).toEqual(["1", "2"]);
        expect(socket.sent[0].path).toBe("L2E=");
        socket.message(success("2", { data: "/wA=" }));
        socket.message(success("1", { data: "AAECAw==" }));
        expect(await second).toMatchObject({ data: "/wA=" });
        expect(await first).toMatchObject({ data: "AAECAw==" });
        client.close();
    });
    it("maps metadata, paginates names, and reads binary data by offset", async () => {
        const { socket, fs, client } = setup();
        const listing = fs.readdir("/");
        await Promise.resolve();
        socket.message(success("1", { entries: [{ name: "YQ==", metadata: meta("DIRECTORY") }], nextOffset: "2", eof: false }));
        await vi.waitFor(() => expect(socket.sent[1].offset).toBe("2"));
        socket.message(success("2", { entries: [{ name: "Yg==", metadata: meta() }] }));
        expect(await listing).toEqual([{ name: "a", type: "dir", ino: BigInt("9007199254740993"), dev: BigInt("64769") }, { name: "b", type: "file", ino: BigInt("9007199254740993"), dev: BigInt("64769") }]);
        const opening = fs.open("/b", { read: true });
        await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
        socket.message(success("3", { metadata: meta() }));
        const file = await opening;
        const reading = file.read(3, 4);
        await vi.waitFor(() => expect(socket.sent).toHaveLength(4));
        expect(socket.sent[3].offset).toBe("3");
        socket.message(success("4", { data: "AP8=" }));
        expect(await reading).toEqual(new Uint8Array([0, 255]));
        expect(convertMetadata(meta())).toMatchObject({ type: "file", mode: 0o644, uid: 1000, gid: 1001, mtimeMs: 10500 });
        client.close();
    });
    it("maps remote errors and rejects malformed responses", async () => {
        const { socket, client } = setup();
        const missing = client.request("GETATTR", "/missing");
        await Promise.resolve();
        socket.message({ requestId: "1", error: "ENOENT", nextOffset: "0", eof: false });
        await expect(missing).rejects.toMatchObject({ code: "ENOENT" });
        const bad = client.request("READ", "/a", BigInt(0), 1);
        await Promise.resolve();
        socket.message(success("2", { data: "%%%" }));
        await expect(bad).rejects.toMatchObject({ code: "EIO" });
        const rejected = client.request("GETATTR", "/bad");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
        socket.message({ type: "error", requestId: "3", error: "EINVAL", message: "bad path" });
        await expect(rejected).rejects.toMatchObject({ code: "EINVAL" });
        client.close();
    });
    it("decodes link targets and omits non-UTF8 names", async () => {
        const { socket, fs, client } = setup();
        const link = fs.readlink("/link");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { linkTarget: "Li4vYQ==" }));
        expect(await link).toBe("/host/a");
        const listing = fs.readdir("/");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
        socket.message(success("2", { entries: [{ name: "/w==", metadata: meta() }] }));
        expect(await listing).toEqual([]); // non-UTF8 names are omitted, not fatal
        client.close();
    });
    it("bounds waits and rejects all pending on teardown", async () => {
        vi.useFakeTimers();
        try {
            const { socket, client } = setup(20);
            const waiting = client.request("GETATTR", "/a");
            const timedOut = expect(waiting).rejects.toMatchObject({ code: "EIO" });
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(21);
            await timedOut;
            const other = client.request("GETATTR", "/b");
            await Promise.resolve();
            socket.disconnect();
            await expect(other).rejects.toMatchObject({ code: "EIO" });
            expect(socket.closed).toBe(true);
        } finally { vi.useRealTimers(); }
    });
    it("rejects pending I/O on a terminal frame or abort", async () => {
        const first = setup();
        const pending = first.client.request("GETATTR", "/a");
        await vi.waitFor(() => expect(first.socket.sent).toHaveLength(1));
        first.socket.message({ type: "closed", reason: "portal_closed" });
        await expect(pending).rejects.toMatchObject({ code: "EIO" });
        expect(first.socket.closed).toBe(true);

        const controller = new AbortController();
        const socket = new Socket();
        const client = new PortalFsClient(4, { socketFactory: () => socket as unknown as WebSocket, location: { protocol: "https:", host: "example.test" }, signal: controller.signal });
        socket.message({ type: "hello", portalId: "6" });
        const read = client.request("READ", "/a", BigInt(0), 1);
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        controller.abort();
        await expect(read).rejects.toMatchObject({ code: "EIO" });
        expect(socket.closed).toBe(true);
    });

    it("rewrites absolute symlink targets under /host and preserves relative ones that stay within lexical depth", async () => {
        const { socket, fs, client } = setup();
        const abs = fs.readlink("/l");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { linkTarget: "L2V0Yy9ob3N0bmFtZQ==" }));
        expect(await abs).toBe("/host/etc/hostname");
        // "/l2" is at host root, so "../a" has nowhere to climb and is clamped to /host/a.
        const rel = fs.readlink("/l2");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
        socket.message(success("2", { linkTarget: "Li4vYQ==" }));
        expect(await rel).toBe("/host/a");
        // A link nested a level deep has enough lexical depth for "../x" to
        // stay within the host root, so it is left relative and unresolved
        // for the guest kernel to follow itself, rather than being
        // rewritten from a guess about where it really points: an ancestor
        // of "/dir" could itself be a symlink elsewhere on the host, which
        // this lexical check can't see, so resolving it here could be wrong.
        const nested = fs.readlink("/dir/link");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
        socket.message(success("3", { linkTarget: "Li4veA==" }));
        expect(await nested).toBe("../x");
        client.close();
    });
    it("clamps a relative symlink target that climbs above the host root instead of escaping /host", async () => {
        const { socket, fs, client } = setup();
        // "/dir/link" only has one directory level above it ("/dir"), but the
        // target climbs two levels; the second ".." must clamp at the host
        // root rather than letting the guest kernel resolve the link to a
        // path outside the /host mount.
        const escape = fs.readlink("/dir/link");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { linkTarget: "Li4vLi4vZXRjL3Bhc3N3ZA==" }));
        expect(await escape).toBe("/host/etc/passwd");
        client.close();
    });
    it("documented limitation: preserves a lexically-safe relative target even if an ancestor directory is itself a symlink elsewhere", async () => {
        // This SDK has no ancestor-symlink resolution: readlink only ever
        // sees the textual request path, e.g. "/linkdir/sub/ln", never a
        // fully resolved real path. If "/linkdir" were itself a symlink to
        // "/real/a", the link's real directory would be "/real/a/sub", not
        // "/linkdir/sub" — but this lexical check has no way to know that.
        // It only guarantees a target can never be used to escape the host
        // root; the common case is preserved verbatim, deferring exact
        // resolution to the guest kernel, which is the same tradeoff a
        // target on a non-symlinked ancestor gets, documented here rather
        // than silently assumed.
        const { socket, fs, client } = setup();
        const target = fs.readlink("/linkdir/sub/ln");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { linkTarget: "Li4vLi4vZm9v" })); // "../../foo"
        expect(await target).toBe("../../foo");
        client.close();
    });
    it("rejects an empty or missing readlink target", async () => {
        const { socket, fs, client } = setup();
        const missing = fs.readlink("/l");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", {}));
        await expect(missing).rejects.toMatchObject({ code: "EIO" });
        const empty = fs.readlink("/l");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
        socket.message(success("2", { linkTarget: "" }));
        await expect(empty).rejects.toMatchObject({ code: "EIO" });
        client.close();
    });
    it("omits special-file and non-UTF8 entries instead of failing the listing", async () => {
        const { socket, fs, client } = setup();
        const listing = fs.readdir("/dev");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { entries: [
            { name: "YQ==", metadata: meta() },
            { name: "c29jaw==", metadata: meta("OTHER") },
            { name: "/w==", metadata: meta() },
            { name: "bGluaw==", metadata: meta("SYMLINK") },
        ] }));
        expect((await listing).map(e => [e.name, e.type])).toEqual([["a", "file"], ["link", "symlink"]]);
        client.close();
    });
    it("carries dev so entries that collide on inode across filesystems stay distinguishable", async () => {
        // procfs (and other pseudo/bind-mounted filesystems) can hand out the
        // same inode number on different mounts; (dev, inode) together is the
        // real identity. Two entries sharing an inode but with different dev
        // must round-trip with their own dev value, not get merged.
        const { socket, fs, client } = setup();
        const entryMeta = (dev: string) => ({ ...meta(), dev });
        const first = fs.getattr("/proc/1/root/x");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message(success("1", { metadata: entryMeta("11") }));
        expect(await first).toMatchObject({ ino: BigInt("9007199254740993"), dev: BigInt(11) });
        const second = fs.getattr("/proc/2/root/x");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
        socket.message(success("2", { metadata: entryMeta("22") }));
        expect(await second).toMatchObject({ ino: BigInt("9007199254740993"), dev: BigInt(22) });

        const listing = fs.readdir("/collide");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
        socket.message(success("3", { entries: [
            { name: "YQ==", metadata: entryMeta("11") },
            { name: "Yg==", metadata: entryMeta("22") },
        ] }));
        expect((await listing).map(e => ({ name: e.name, ino: e.ino, dev: e.dev }))).toEqual([
            { name: "a", ino: BigInt("9007199254740993"), dev: BigInt(11) },
            { name: "b", ino: BigInt("9007199254740993"), dev: BigInt(22) },
        ]);
        client.close();
    });
    it("shrinks readdir pages after a bridge response-too-large error", async () => {
        const { socket, fs, client } = setup();
        const listing = fs.readdir("/big");
        const sizes: unknown[] = [];
        for (let i = 1; i <= 2; i++) {
            await vi.waitFor(() => expect(socket.sent).toHaveLength(i));
            sizes.push(socket.sent[i - 1].size);
            socket.message({ type: "error", requestId: String(i), error: "EIO", message: "response too large" });
        }
        await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
        sizes.push(socket.sent[2].size);
        socket.message(success("3", { entries: [{ name: "YQ==", metadata: meta() }] }));
        expect((await listing).map(e => e.name)).toEqual(["a"]);
        expect(sizes).toEqual([128, 64, 32]);
        client.close();
    });
    it("does not retry other EIO errors and gives up at the smallest page", async () => {
        const { socket, fs, client } = setup();
        const failing = fs.readdir("/x");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message({ type: "error", requestId: "1", error: "EIO", message: "disk" });
        await expect(failing).rejects.toMatchObject({ code: "EIO" });
        expect(socket.sent).toHaveLength(1);
        const hopeless = fs.readdir("/y");
        for (let i = 2; i <= 9; i++) {
            await vi.waitFor(() => expect(socket.sent).toHaveLength(i));
            socket.message({ type: "error", requestId: String(i), error: "EIO", message: "response too large" });
        }
        await expect(hopeless).rejects.toMatchObject({ code: "EIO" });
        expect(socket.sent.at(-1)?.size).toBe(1);
        client.close();
    });
    it("bounds a multi-page listing by the operation deadline", async () => {
        vi.useFakeTimers();
        try {
            const { socket, fs, client } = setup(15_000);
            const listing = fs.readdir("/slow");
            const outcome = expect(listing).rejects.toMatchObject({ code: "EIO" });
            let next = 1;
            // Each page succeeds after 10s; the 30s budget must run out well before 9p's 60s timeout.
            for (let page = 0; page < 5; page++) {
                await vi.advanceTimersByTimeAsync(10_000);
                if (socket.sent.length < next) break;
                socket.message(success(String(next), { entries: [], nextOffset: String(next), eof: false }));
                next++;
            }
            await vi.advanceTimersByTimeAsync(15_000);
            await outcome;
            expect(FS_OPERATION_DEADLINE_MS).toBeLessThan(FS_NINEP_REQUEST_TIMEOUT_MS);
            client.close();
        } finally { vi.useRealTimers(); }
    });
    it("probes host root and surfaces clear errors on ENOTSUP, timeout, or non-directory root", async () => {
        const ok = setup();
        const probeOk = ok.fs.probe();
        await vi.waitFor(() => expect(ok.socket.sent).toHaveLength(1));
        expect(ok.socket.sent[0]).toMatchObject({ operation: "GETATTR", path: "Lw==", offset: "0" });
        ok.socket.message(success("1", { metadata: meta("DIRECTORY") }));
        await expect(probeOk).resolves.toMatchObject({ type: "dir" });
        ok.client.close();

        const unsupported = setup();
        const probeUnsupported = unsupported.fs.probe();
        await vi.waitFor(() => expect(unsupported.socket.sent).toHaveLength(1));
        unsupported.socket.message({ requestId: "1", error: "ENOTSUP", nextOffset: "0", eof: false });
        await expect(probeUnsupported).rejects.toMatchObject({
            code: "ENOTSUP",
            message: expect.stringContaining("does not support host filesystem mounting"),
        });
        unsupported.client.close();

        const notDir = setup();
        const probeNotDir = notDir.fs.probe();
        await vi.waitFor(() => expect(notDir.socket.sent).toHaveLength(1));
        notDir.socket.message(success("1", { metadata: meta("REGULAR") }));
        await expect(probeNotDir).rejects.toMatchObject({ code: "ENOTDIR" });
        notDir.client.close();

        vi.useFakeTimers();
        try {
            const stale = setup(15_000);
            const probeStale = stale.fs.probe(50);
            const outcome = expect(probeStale).rejects.toMatchObject({
                code: "ETIMEDOUT",
                message: expect.stringContaining("predate portal FS support"),
            });
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(51);
            await outcome;
            stale.client.close();
        } finally { vi.useRealTimers(); }
    });
    it("records and clears lastError across getattr calls", async () => {
        const { socket, fs, client } = setup();
        const failing = fs.getattr("/");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(1));
        socket.message({ type: "error", requestId: "1", error: "EIO", message: "bridge error" });
        await expect(failing).rejects.toMatchObject({ code: "EIO" });
        expect(fs.lastError?.message).toContain("bridge error");
        const recovering = fs.getattr("/");
        await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
        socket.message(success("2", { metadata: meta("DIRECTORY") }));
        await recovering;
        expect(fs.lastError).toBeNull();
        client.close();
    });
});
