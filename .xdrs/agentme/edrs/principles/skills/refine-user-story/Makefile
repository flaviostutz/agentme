SHELL := /bin/bash

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/refine-user-story: not bundled (agentme-edr-005 rule 08), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/refine-user-story: $@"

test:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/refine-user-story: $@"
	@for name in get-github-contents change-github-contents get-azure-devops-contents change-azure-devops-contents get-web-contents; do \
		grep -q "$$name/SKILL.md" SKILL.md || { echo "link to $$name missing"; exit 1; }; \
	done

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/refine-user-story: $@"
	rm -rf dist
