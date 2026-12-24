# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM lukemathwalker/cargo-chef:0.1.73-rust-1.91.1-slim-trixie AS planner
WORKDIR /tmp/realm-build/realm/implants
COPY implants .
RUN cargo chef prepare --recipe-path recipe.json

FROM lukemathwalker/cargo-chef:0.1.73-rust-1.91.1-slim-trixie AS chef

FROM mcr.microsoft.com/devcontainers/base:trixie

ARG ZIG_VERSION=0.16.0

ENV GOPATH=/go
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    NVM_DIR=/usr/local/share/nvm \
    PATH=$GOPATH/bin:/usr/local/bin:/usr/local/go/bin:/usr/local/cargo/bin:$PATH \
    RUST_VERSION=1.91.1 \
    GOLANG_VERSION=1.26.2 \
    NODE_VERSION=20 \
    PNPM_VERSION=latest \
    NVM_VERSION=latest

COPY .devcontainer/library-scripts/*.sh .devcontainer/library-scripts/*.env /tmp/library-scripts/

# Install Jekyll
RUN bash /tmp/library-scripts/jekyll-debian.sh

# Install additional dependencies
#   - Git: git-lfs
#   - Rust Cross-compilation: musl-tools gcc-mingw-w64
#   - Protobuf: protobuf-compiler protoc-gen-go protoc-gen
#   - Screenshots (libreport): libgbm-dev libx11-dev libssl-dev pkg-config libclang-dev libxcb1-dev libxrandr-dev libdbus-1-dev libpipewire-0.3-dev libwayland-dev libegl-dev
#   - SSH / PAM: libpam0g-dev
RUN apt update && apt install -y git-lfs musl-tools gcc-mingw-w64 protobuf-compiler protoc-gen-go protoc-gen-go-grpc libgbm-dev libx11-dev libssl-dev pkg-config libclang-dev libxcb1-dev libxrandr-dev libdbus-1-dev libpipewire-0.3-dev libwayland-dev libegl-dev libpam0g-dev

RUN echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" \
    | tee -a /etc/apt/sources.list.d/google-cloud-sdk.list && curl https://packages.cloud.google.com/apt/doc/apt-key.gpg | \
    gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg && apt-get update -y && apt-get install google-cloud-cli -y

RUN apt-get update && apt-get install -y gnupg && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(grep -oP '(?<=UBUNTU_CODENAME=).*' /etc/os-release || lsb_release -cs) main" | \
    tee /etc/apt/sources.list.d/hashicorp.list && wget -O- https://apt.releases.hashicorp.com/gpg | \
    gpg --dearmor | tee /usr/share/keyrings/hashicorp-archive-keyring.gpg > /dev/null && \
    apt update && apt-get install -y terraform

RUN wget "https://ziglang.org/download/$ZIG_VERSION/zig-$(uname -m)-linux-$ZIG_VERSION.tar.xz" -O /tmp/zig.tar.xz && \
    mkdir /usr/local/bin/zig && tar -xvf "/tmp/zig.tar.xz" --strip-components=1 -C /usr/local/bin/zig && \
    echo "export PATH=\"\$PATH:/usr/local/bin/zig/\"" >> /etc/bash.bashrc

# Install Golang
# https://github.com/docker-library/golang/blob/master/1.24/trixie/Dockerfile
RUN set -eux; \
    now="$(date '+%s')"; \
    arch="$(dpkg --print-architecture)"; arch="${arch##*-}"; \
    url=; \
    case "$arch" in \
    'amd64') \
    url="https://dl.google.com/go/go$GOLANG_VERSION.linux-amd64.tar.gz"; \
    sha256='990e6b4bbba816dc3ee129eaeaf4b42f17c2800b88a2166c265ac1a200262282'; \
    ;; \
    'arm64') \
    url="https://dl.google.com/go/go$GOLANG_VERSION.linux-arm64.tar.gz"; \
    sha256='c958a1fe1b361391db163a485e21f5f228142d6f8b584f6bef89b26f66dc5b23'; \
    ;; \
    *) echo >&2 "error: unsupported architecture '$arch' (likely packaging update needed)"; exit 1 ;; \
    esac; \
    wget -O go.tgz.asc "$url.asc"; \
    wget -O go.tgz "$url" --progress=dot:giga; \
    echo "$sha256 *go.tgz" | sha256sum -c -; \
    \
    # https://github.com/golang/go/issues/14739#issuecomment-324767697
    GNUPGHOME="$(mktemp -d)"; export GNUPGHOME; \
    # https://www.google.com/linuxrepositories/
    gpg --batch --keyserver keyserver.ubuntu.com --recv-keys 'EB4C 1BFD 4F04 2F6D DDCC  EC91 7721 F63B D38B 4796'; \
    # let's also fetch the specific subkey of that key explicitly that we expect "go.tgz.asc" to be signed by, just to make sure we definitely have it
    gpg --batch --keyserver keyserver.ubuntu.com --recv-keys '2F52 8D36 D67B 69ED F998  D857 78BD 6547 3CB3 BD13'; \
    gpg --batch --verify go.tgz.asc go.tgz; \
    gpgconf --kill all; \
    rm -rf "$GNUPGHOME" go.tgz.asc; \
    \
    tar -C /usr/local -xzf go.tgz; \
    rm go.tgz; \
    mkdir -p "$GOPATH/src" "$GOPATH/bin" && chmod -R 1777 "$GOPATH" && \
    go version;

# Install node
RUN mkdir -p /usr/local/share/nvm && \
    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && \
    bash -c "source $NVM_DIR/nvm.sh && nvm install $NODE_VERSION"

RUN echo 'source $NVM_DIR/nvm.sh' >> /etc/bash.bashrc

# Install Python
# https://github.com/docker-library/python/blob/master/3.12/slim-trixie/Dockerfile
RUN apt update && apt install -y python3

RUN rm -rf /var/lib/apt/lists/* && rm -rf /tmp/*


RUN install -d -o vscode -g vscode -m 755 $RUSTUP_HOME && \
    install -d -o vscode -g vscode -m 755 $CARGO_HOME && \
    install -d -o vscode -g vscode -m 755 /opt/realm-cache/target

RUN apt update && apt install -y direnv && \
    echo 'eval "$(direnv hook bash)"' >> /etc/bash.bashrc

USER vscode

# Install rust
# https://github.com/rust-lang/docker-rust/blob/master/stable/trixie/Dockerfile
RUN set -eux; \
    \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
    'amd64') \
    rustArch='x86_64-unknown-linux-gnu'; \
    rustupSha256='20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c'; \
    ;; \
    'arm64') \
    rustArch='aarch64-unknown-linux-gnu'; \
    rustupSha256='e3853c5a252fca15252d07cb23a1bdd9377a8c6f3efa01531109281ae47f841c'; \
    ;; \
    *) \
    echo >&2 "unsupported architecture: $arch"; \
    exit 1; \
    ;; \
    esac; \
    \
    url="https://static.rust-lang.org/rustup/archive/1.28.2/${rustArch}/rustup-init"; \
    wget -O /tmp/rustup-init --progress=dot:giga "$url"; \
    echo "${rustupSha256} /tmp/rustup-init" | sha256sum -c -; \
    chmod +x /tmp/rustup-init; \
    /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain $RUST_VERSION --default-host ${rustArch}; \
    rm /tmp/rustup-init; \
    chmod -R a+w $RUSTUP_HOME $CARGO_HOME; \
    rustup --version; \
    cargo --version; \
    rustc --version; \
    rustup target add aarch64-unknown-linux-gnu \
    x86_64-unknown-linux-musl x86_64-pc-windows-gnu \
    x86_64-pc-windows-msvc aarch64-apple-darwin x86_64-apple-darwin; \
    rustup component add rustfmt clippy; \
    rustup component add rust-src --toolchain nightly-x86_64-unknown-linux-gnu; \
    cargo install cargo-zigbuild; \
    cargo +1.89.0 install cargo-xwin --version 0.23.1 --locked

ARG TARGETARCH
COPY --from=chef --chown=vscode:vscode /usr/local/cargo/bin/cargo-chef /usr/local/cargo/bin/cargo-chef
COPY --from=planner --chown=vscode:vscode /tmp/realm-build/realm/implants/recipe.json /tmp/realm-build/realm/implants/recipe.json
RUN set -eux; \
    cd /tmp/realm-build/realm/implants; \
    cargo chef cook --no-build --recipe-path recipe.json; \
    cargo fetch --locked; \
    if [ "${TARGETARCH:-$(dpkg --print-architecture)}" = "amd64" ]; then \
        export CARGO_TARGET_DIR=/opt/realm-cache/target; \
        cargo chef cook --release --locked --bin imix --target x86_64-unknown-linux-musl --recipe-path recipe.json; \
        cargo chef cook --release --locked --package imix --target x86_64-pc-windows-gnu --recipe-path recipe.json; \
        WORKSPACE_PKGS="$(cargo metadata --no-deps --format-version=1 --locked | python3 -c "import json,sys; m=json.load(sys.stdin); ids=set(m['workspace_members']); print(' '.join('-p '+p['name'] for p in m['packages'] if p['id'] in ids))")"; \
        cargo clean --release $WORKSPACE_PKGS; \
        cargo clean --release --target x86_64-unknown-linux-musl $WORKSPACE_PKGS; \
        cargo clean --release --target x86_64-pc-windows-gnu $WORKSPACE_PKGS; \
        find "$CARGO_TARGET_DIR" -type f \( -name 'imix*' -o -name 'libimix*' \) -path '*/release/*' -delete; \
        chmod -R a+rwX "$CARGO_TARGET_DIR"; \
    fi; \
    rm -rf /tmp/realm-build; \
    chmod -R a+rwX /usr/local/cargo
LABEL realm.prewarmed-target-dir.amd64="/opt/realm-cache/target" \
      realm.prewarmed-target-dir.arm64="noop"
