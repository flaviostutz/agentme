SHELL := /bin/bash

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/research-topic: not bundled (agentme-edr-005 rule 08), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/research-topic: $@"

test:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/research-topic: $@"
	@for name in get-web-contents get-web-search-contents; do \
		grep -q "$$name/SKILL.md" SKILL.md || { echo "link to $$name missing"; exit 1; }; \
	done

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/research-topic: $@"
	rm -rf dist
