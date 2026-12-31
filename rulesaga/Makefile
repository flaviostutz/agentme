SHELL := /bin/bash
export UV_PROJECT_ENVIRONMENT := $(abspath .)/.venv

all: build lint test

setup:
	mise install
	$(MAKE) install

install build lint lint-fix test-unit test-integration test-stress test-stress-attack test-stress-postgres update-lockfile publish:
	$(MAKE) -C lib $@

test-examples: build
	@set -e; for example in examples/*/; do $(MAKE) -C $$example run; done

# 30 generated applications up to 6,000 rules, about 2 hours; see test-stress-huge/README.md
test-stress-huge:
	$(MAKE) -C test-stress-huge $@

# odd rules and inputs on several engines, a few minutes; see test-stress-rules/README.md
test-stress-rules:
	$(MAKE) -C test-stress-rules $@

# test is the fast suite; test-integration and test-stress run apart and must pass before a release
test: test-unit test-examples

clean:
	$(MAKE) -C lib clean
	rm -rf .venv .cache

.PHONY: all setup install build lint lint-fix test-unit test-integration test-stress test-stress-attack test-stress-postgres test-stress-huge test-stress-rules test-examples test update-lockfile publish clean
