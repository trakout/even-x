FROM rust:1.94-bookworm AS rust-build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src/ ./src/
RUN cargo build --release --locked

FROM scratch AS binary
COPY --from=rust-build /src/target/release/even-x /even-x

FROM debian:bookworm-slim
COPY --from=rust-build /src/target/release/even-x /usr/local/bin/even-x
USER 65534:65534
ENTRYPOINT ["even-x"]
