SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/open-browser-playwright: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/application/skills/open-browser-playwright: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/application/skills/open-browser-playwright: $@"
	$(MAKE) -C scripts test
	@$(MISE) $(TSX) scripts/src/adapters/cli/open-browser.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 64 ]; then echo "runner: expected exit 64, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/application/skills/open-browser-playwright: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
