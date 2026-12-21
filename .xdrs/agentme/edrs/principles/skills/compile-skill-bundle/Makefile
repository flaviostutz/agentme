SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/compile-skill-bundle: not bundled (it is the compiler itself, see agentme-edr-006), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/compile-skill-bundle: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/compile-skill-bundle: $@"
	$(MAKE) -C scripts test
	@cd scripts && $(MISE) $(TSX) src/adapters/cli/compile-skill-bundle.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/compile-skill-bundle: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
