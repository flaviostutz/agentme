SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: not bundled (agentme-edr-005 rule 08), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	[ -f references/focus-card.md ] || { echo "references/focus-card.md missing"; exit 1; }
	$(MAKE) -C scripts test
	@$(MISE) $(TSX) scripts/src/adapters/cli/update-section.ts --help > /dev/null 2>&1 || { echo "runner: --help failed"; exit 1; }

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
