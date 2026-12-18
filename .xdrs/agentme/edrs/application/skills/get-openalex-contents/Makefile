SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15
KEYCHAIN := npx -y cross-keychain@2.0.0

SCRIPT_DEPS := ../skill-commons

# Guard of agentme-edr-005 rule 03: the sibling library exists and only shared/<dep>.ts imports it.
check-script-deps:
	@for d in $(SCRIPT_DEPS); do \
		n=$$(basename $$d); \
		[ -f $$d/scripts/src/index.ts ] || { echo "missing script dependency $$d"; exit 1; }; \
		[ ! -f $$d/Makefile ] || ! grep -q '^SCRIPT_DEPS *:= *[^ ]' $$d/Makefile || { echo "$$d must not declare SCRIPT_DEPS"; exit 1; }; \
		grep -q "$$n/scripts/src/index'" scripts/src/shared/$$n.ts || { echo "scripts/src/shared/$$n.ts must import $$n/scripts/src/index"; exit 1; }; \
		if grep -rl "$$n/scripts" scripts/src --include='*.ts' | grep -v "scripts/src/shared/$$n.ts"; then \
			echo "only scripts/src/shared/$$n.ts may import $$n"; exit 1; \
		fi; \
	done

lint test: check-script-deps

.PHONY: build lint test clean setup-secrets check-script-deps

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/get-openalex-contents: not bundled (agentme-edr-005 rule 08), nothing to build"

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
