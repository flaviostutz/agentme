SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/change-azure-devops-contents: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/application/skills/change-azure-devops-contents: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/application/skills/change-azure-devops-contents: $@"
	$(MAKE) -C scripts test
	@echo '[]' | $(MISE) $(TSX) scripts/src/adapters/cli/pr-comment-reply.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 0 ]; then echo "runner: expected exit 0, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/application/skills/change-azure-devops-contents: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
