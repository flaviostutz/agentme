SHELL := /bin/bash
MISE := mise exec --

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/bdrs/operations/skills/analyse-cvs: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/bdrs/operations/skills/analyse-cvs: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/bdrs/operations/skills/analyse-cvs: $@"
	$(MAKE) -C scripts test
	$(MISE) uvx --from scripts cvs-stage --help > /dev/null
	$(MISE) uvx --from scripts cvs-redact --help > /dev/null
	$(MISE) uvx --from scripts cvs-organise --help > /dev/null
	$(MISE) uvx --from scripts cvs-slug --help > /dev/null
	$(MISE) uvx --from scripts cvs-score --help > /dev/null
	$(MISE) uvx --from scripts cvs-check --help > /dev/null
	$(MISE) uvx --from scripts cvs-rank --help > /dev/null
	$(MISE) uvx --from scripts cvs-sources --help > /dev/null
	$(MISE) uvx --from scripts cvs-publish --help > /dev/null

clean:
	@echo ">>> .xdrs/agentme/bdrs/operations/skills/analyse-cvs: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
