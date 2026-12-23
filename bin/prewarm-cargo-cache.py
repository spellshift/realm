#!/usr/bin/env python3
"""Pre-fetch and pre-compile external Rust dependencies for the devcontainer."""

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import tomllib

PREWARM_TARGETS = (
    ("x86_64-unknown-linux-musl", ("--bin", "imix")),
    ("x86_64-pc-windows-gnu", ()),
)
IMPLICIT_BIN_CRATES = ("imix", "golem", "eldritch-lsp")


def stub_workspace_targets(source_dir: pathlib.Path) -> None:
    """Create empty source stubs so Cargo resolves and builds external deps without real source."""
    for manifest in source_dir.rglob("Cargo.toml"):
        data = tomllib.loads(manifest.read_text())
        if "package" not in data:
            continue

        bin_paths = {target["path"] for target in data.get("bin", []) if "path" in target}
        paths = ["src/lib.rs"]
        if data["package"]["name"] in IMPLICIT_BIN_CRATES:
            paths.append("src/main.rs")
        if "lib" in data and "path" in data["lib"]:
            paths.append(data["lib"]["path"])
        paths.extend(bin_paths)
        paths.extend(
            target.get("path", f"benches/{target['name']}.rs")
            for target in data.get("bench", [])
        )

        for rel_path in paths:
            stub = manifest.parent / rel_path
            stub.parent.mkdir(parents=True, exist_ok=True)
            is_bin = rel_path.endswith("main.rs") or rel_path in bin_paths
            stub.write_text("fn main() {}\n" if is_bin else "")


def clean_workspace_artifacts(source_dir: pathlib.Path, target_dir: pathlib.Path, env: dict[str, str]) -> None:
    """Remove stubbed workspace crate artifacts so real builds never reuse stubs."""
    raw = subprocess.check_output(
        ["cargo", "metadata", "--no-deps", "--format-version=1", "--locked"],
        cwd=source_dir,
        env=env,
    )
    metadata = json.loads(raw)
    members = set(metadata["workspace_members"])
    packages = [pkg["name"] for pkg in metadata["packages"] if pkg["id"] in members]
    package_args = [arg for name in packages for arg in ("-p", name)]

    for target in (None, *(t for t, _ in PREWARM_TARGETS)):
        cmd = ["cargo", "clean", "--release", *package_args]
        if target:
            cmd.extend(("--target", target))
        subprocess.run(cmd, cwd=source_dir, env=env, check=True)

    for artifact in target_dir.rglob("*"):
        if not artifact.is_file():
            continue
        if "release" not in artifact.parts:
            continue
        if artifact.name.startswith(("imix", "libimix")):
            artifact.unlink()


def chmod_world_writable(path: pathlib.Path) -> None:
    if path.exists():
        subprocess.run(["chmod", "-R", "a+rwX", str(path)], check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=pathlib.Path, required=True)
    parser.add_argument("--target-dir", type=pathlib.Path, required=True)
    parser.add_argument("--arch", required=True)
    parser.add_argument("--cargo-home", type=pathlib.Path, default=pathlib.Path("/usr/local/cargo"))
    parser.add_argument("--keep-source", action="store_true")
    args = parser.parse_args()

    stub_workspace_targets(args.source_dir)
    subprocess.run(["cargo", "fetch", "--locked"], cwd=args.source_dir, check=True)

    if args.arch == "amd64":
        env = os.environ.copy()
        env["CARGO_TARGET_DIR"] = str(args.target_dir)
        for target, extra_args in PREWARM_TARGETS:
            subprocess.run(
                ["cargo", "build", "--release", *extra_args, f"--target={target}", "--locked"],
                cwd=args.source_dir,
                env=env,
                check=True,
            )
        clean_workspace_artifacts(args.source_dir, args.target_dir, env)
        chmod_world_writable(args.target_dir)

    if not args.keep_source:
        shutil.rmtree(args.source_dir, ignore_errors=True)
    chmod_world_writable(args.cargo_home)


if __name__ == "__main__":
    main()
