FROM debian:bookworm-slim
ARG TARGETARCH
COPY --chmod=0755 bin/${TARGETARCH}/even-x /usr/local/bin/even-x
USER 65534:65534
ENTRYPOINT ["even-x"]
