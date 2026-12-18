SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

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

.PHONY: build lint test clean check-script-deps

build: clean
	@echo ">>> .xdrs/agentme/edrs/application/skills/change-azure-devops-contents: not bundled (agentme-edr-005 rule 08), nothing to build"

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
