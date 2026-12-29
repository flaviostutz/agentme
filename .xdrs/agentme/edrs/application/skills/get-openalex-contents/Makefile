SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15
KEYCHAIN := npx -y cross-keychain@2.0.0

.PHONY: build lint test clean setup-secrets

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: $@"
	$(MAKE) -C scripts test
	@OPENALEX_NO_KEY=1 $(MISE) $(TSX) scripts/src/adapters/cli/works-list.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: $@"
	rm -rf dist
	$(MAKE) -C scripts clean

# Stores the optional OpenAlex API key in the OS keychain (agentme-edr-124); prompts without echo.
setup-secrets:
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: $@"
	@read -r -s -p "OpenAlex API key (https://openalex.org/settings/api): " key; echo; \
		printf '%s' "$$key" | $(MISE) $(KEYCHAIN) set get-openalex-contents api-key --password-stdin
