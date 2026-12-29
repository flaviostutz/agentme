SHELL := /bin/bash
# set to a trusted source of the library: a pinned version, a release tag or a wheel file
LIBRARY ?=
export VIRTUAL_ENV := $(CURDIR)/.venv
UV := mise exec -- uv
CLI := mise exec -- $(VIRTUAL_ENV)/bin/stateful-rules
CATALOG := --catalog order_payment.models:MODELS --rules order_payment
CHECKS := --connectors order_payment.adapters.cli.main:connectors

all: build lint test

setup:
	mise trust --quiet
	mise install
	$(UV) venv --quiet --allow-existing $(VIRTUAL_ENV)
	@test -n "$(LIBRARY)" || { echo "set LIBRARY in the Makefile" >&2; exit 1; }
	$(UV) pip install --quiet "$(LIBRARY)"

build: setup

lint:
	$(CLI) lint $(CATALOG) $(CHECKS)

# regenerates the generated files; after changing what a rule does, update its description or ARGS="--confirm <rule>"
lint-rules-write:
	$(CLI) lint $(CATALOG) $(CHECKS) --write $(ARGS)

test:
	$(CLI) scenarios $(CATALOG)

run:
	PYTHONDONTWRITEBYTECODE=1 mise exec -- $(VIRTUAL_ENV)/bin/python -m order_payment.adapters.cli.main

clean:
	rm -rf .venv .cache

.PHONY: all setup build lint lint-rules-write test run clean
