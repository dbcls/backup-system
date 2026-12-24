.PHONY: all build test lint fmt tidy clean

BINARY := zuke
BUILD_FLAGS := -trimpath -ldflags="-s -w"

all: build

build:
	CGO_ENABLED=0 go build $(BUILD_FLAGS) -o $(BINARY) ./cmd/zuke

test:
	go test ./... -race -shuffle=on

lint:
	golangci-lint run

fmt:
	gofumpt -w .

tidy:
	go mod tidy

clean:
	rm -f $(BINARY)
