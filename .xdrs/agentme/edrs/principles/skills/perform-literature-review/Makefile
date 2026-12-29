SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: not bundled (agentme-edr-006: compile-skill-bundle distributes skills), nothing to build"

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	$(MAKE) -C scripts lint

test:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	$(MAKE) -C scripts test
	@for name in get-openalex-contents get-web-search-contents get-web-contents; do \
		grep -q "$$name/SKILL.md" SKILL.md || { echo "link to $$name missing"; exit 1; }; \
	done
	@for f in review-template question-templates data-templates source-note-template; do \
		[ -f .assets/$$f.md ] || { echo "template $$f missing"; exit 1; }; \
	done
	@$(MISE) $(TSX) scripts/src/adapters/cli/score.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
