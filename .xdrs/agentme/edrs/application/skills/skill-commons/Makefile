# Skill Makefile (agentme-edr-005 rule 08). skill-commons is a library skill: no bundle build.
SHELL := /bin/bash

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/skill-commons: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/application/skills/skill-commons: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/application/skills/skill-commons: $@"
	$(MAKE) -C scripts test

clean:
	@echo ">>> .xdrs/agentme/edrs/application/skills/skill-commons: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
