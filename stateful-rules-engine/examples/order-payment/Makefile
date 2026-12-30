SHELL := /bin/bash
export VIRTUAL_ENV := $(abspath ../../.venv)
export UV_CACHE_DIR := $(abspath ../../.cache/uv)
export PYTHONDONTWRITEBYTECODE := 1
UV := mise exec -- uv
CLI := $(VIRTUAL_ENV)/bin/stateful-rules
CATALOG := --catalog order_payment.models:MODELS --rules order_payment

# writes manifest.json and _generated/; commit them
build:
	$(UV) pip install --quiet --reinstall ../../lib/dist/*.whl
	$(CLI) build $(CATALOG) --connectors order_payment.shared.adapters.cli.main:connectors

# the library is installed from the built wheel, as a consumer would
run:
	$(UV) pip install --quiet --reinstall ../../lib/dist/*.whl
	$(CLI) lint $(CATALOG) --connectors order_payment.shared.adapters.cli.main:connectors
	$(CLI) scenarios $(CATALOG)
	$(VIRTUAL_ENV)/bin/python -m order_payment.shared.adapters.cli.main

.PHONY: build run
