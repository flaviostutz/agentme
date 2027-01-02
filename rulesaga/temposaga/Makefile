SHELL := /bin/bash
export UV_PROJECT_ENVIRONMENT := $(abspath ..)/.venv
UV := mise exec -- uv
export TEMPORAL_PORT ?= 17233
COMPOSE := docker compose -f tests_stress/postgres/compose.yaml

all: build lint test

install:
	$(UV) sync --all-packages --frozen --all-extras --dev

build: install
	$(UV) build --package temposaga --out-dir ../dist

# format, style and CVE checks cover the whole workspace and run from ../Makefile
lint: install
	$(UV) run --all-packages ruff check .
	$(UV) run --all-packages ty check

lint-fix: install
	$(UV) run --all-packages ruff format .
	$(UV) run --all-packages ruff check . --fix

# functional tests with the coverage gate
test-unit: install
	$(UV) run --all-packages pytest tests -n auto --cov=src/temposaga --cov-branch --cov-report=term-missing --cov-fail-under=80

# needs a real Temporal server: it starts a development server, or uses TEMPORAL_ADDRESS
test-integration: install
	$(UV) run --all-packages pytest tests_integration

# regressions of edge cases: concurrency, faulty parties, limits, restores, rule changes, dead ends, randomness
test-stress: install
	$(UV) run --all-packages pytest tests_stress -n auto

# the generated applications as sessions, hours; see tests_stress_huge/README.md
test-stress-huge test-stress-huge-temporal:
	$(MAKE) -C tests_stress_huge $@

# only the hostile requests and floods found by attacking the system; test-stress runs them too
test-stress-attack: install
	$(UV) run --all-packages pytest tests_stress/attacks_test.py -n auto

# the real-server ones again on Temporal with Postgres, including a database restore; needs Docker
test-stress-postgres: install
	$(COMPOSE) up -d --wait
	TEMPORAL_ADDRESS=localhost:$(TEMPORAL_PORT) $(UV) run --all-packages pytest tests_integration tests_stress -m real_server; \
		code=$$?; $(COMPOSE) down -v; exit $$code

# test is the fast suite; test-integration and test-stress run apart and must pass before a release
test: test-unit

# local figures, about a minute; not part of the tests
benchmark: install
	$(UV) run --all-packages python tests_benchmark/load.py

clean:
	rm -rf .cache

.PHONY: all install build lint lint-fix test test-unit test-integration test-stress test-stress-attack test-stress-postgres test-stress-huge test-stress-huge-temporal benchmark clean
