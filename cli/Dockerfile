FROM docker.io/golangci/golangci-lint:v2.16.0 AS golangci-lint

FROM docker.io/library/golang:1.27.5-trixie AS dev
COPY --from=golangci-lint /usr/bin/golangci-lint /usr/local/bin/golangci-lint
# The tests run the commands of README.txt, which need jq.
RUN apt-get update \
    && apt-get install -y --no-install-recommends jq \
    && rm -rf /var/lib/apt/lists/*
RUN go install mvdan.cc/gofumpt@v0.12.0
WORKDIR /src
CMD ["sleep", "infinity"]
