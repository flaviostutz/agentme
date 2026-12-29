SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/publish-actions-to-azure-devops: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/application/skills/publish-actions-to-azure-devops: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/application/skills/publish-actions-to-azure-devops: $@"
	$(MAKE) -C scripts test
	@$(MISE) $(TSX) scripts/src/adapters/cli/plan.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/application/skills/publish-actions-to-azure-devops: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
