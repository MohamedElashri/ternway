# ternway development tasks. `make` lists them.

CARGO_MANIFEST := --manifest-path src-tauri/Cargo.toml
DEBUG_BINARY := src-tauri/target/debug/ternway
RELEASE_BINARY := src-tauri/target/release/ternway

.DEFAULT_GOAL := help
.PHONY: help install dev build build-debug run run-release check test test-ts test-rust test-ssh-password test-openssh test-managed-tools lint fmt fmt-check bench clean qa-macos test-soak

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

node_modules: package-lock.json
	npm ci
	@touch node_modules

install: node_modules ## Install JavaScript dependencies (npm ci)

dev: node_modules ## Run the app with hot reload (tauri dev)
	npm run tauri dev

build: node_modules ## Release bundles for this OS (.deb/.rpm/.AppImage or .app/.dmg)
	npm run tauri build

build-debug: node_modules ## Debug binary with the frontend embedded, no bundles
	npm run tauri build -- --debug --no-bundle

qa-macos: node_modules ## Build an isolated, ad-hoc-signed macOS QA app
	@test "$$(uname -s)" = Darwin
	npm run tauri -- build --debug --bundles app --config '{"productName":"Ternway QA","identifier":"dev.elashri.ternway.qa","bundle":{"createUpdaterArtifacts":false}}'
	codesign --force --deep --sign - --identifier dev.elashri.ternway.qa "src-tauri/target/debug/bundle/macos/Ternway QA.app"
	codesign --verify --deep --strict "src-tauri/target/debug/bundle/macos/Ternway QA.app"

run: build-debug ## Build and start the debug binary
	$(DEBUG_BINARY)

run-release: node_modules ## Build and start an optimized binary, e.g. for bench/throughput.sh
	npm run tauri build -- --no-bundle
	$(RELEASE_BINARY)

check: node_modules ## Type-check and build the frontend, cargo check the backend
	npm run check

test: test-ts test-rust ## Run all tests

test-ts: node_modules ## Frontend tests (node --test)
	npm run test:frontend

test-rust: ## Backend tests (cargo test)
	cargo test $(CARGO_MANIFEST) --lib

test-ssh-password: ## Real SSH password and keyboard-interactive fixture (see DEVELOPER_GUIDE.md)
	TERNWAY_SSH_TEST_PYTHON="$${TERNWAY_SSH_TEST_PYTHON:-python3}" cargo test $(CARGO_MANIFEST) --lib password_login_tests -- --ignored

test-openssh: ## Native OpenSSH config, jump/proxy, authentication and PTY lifecycle fixtures
	TERNWAY_SSH_TEST_PYTHON="$${TERNWAY_SSH_TEST_PYTHON:-python3}" cargo test $(CARGO_MANIFEST) --lib loopback_openssh -- --ignored

test-managed-tools: ## Managed SSH tools and service forwarding against a disposable password fixture
	@task_trust_dir="$$(mktemp -d /tmp/ternway-managed-qa.XXXXXX)"; \
	trap 'rm -rf "$$task_trust_dir"' EXIT; \
	TERNWAY_QA_KNOWN_HOSTS="$$task_trust_dir/known_hosts" TERNWAY_SSH_TEST_PYTHON="$${TERNWAY_SSH_TEST_PYTHON:-python3}" cargo test $(CARGO_MANIFEST) --lib managed_tools_loopback -- --ignored --test-threads=1 --nocapture

test-soak: ## Repeated real PTY lifecycle, job cleanup, Unicode/output and resize checks
	cargo test $(CARGO_MANIFEST) --lib repeated_terminal_lifecycle_soak -- --ignored --nocapture --test-threads=1

lint: node_modules ## TypeScript type check and clippy
	npx tsc --noEmit
	cargo clippy $(CARGO_MANIFEST)

fmt: ## Format the Rust code
	cargo fmt $(CARGO_MANIFEST)

fmt-check: ## Check formatting of the Rust code
	cargo fmt $(CARGO_MANIFEST) --check

bench: ## Output throughput benchmark; run it inside ternway and another terminal
	bench/throughput.sh

clean: ## Remove build output (frontend dist and Rust target)
	rm -rf dist
	cargo clean $(CARGO_MANIFEST)
