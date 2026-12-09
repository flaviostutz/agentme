SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

# Bundling dependencies per _core-adr-policy-021 (skill-bundling): contents skills
# activated at runtime that must be resolvable from a standalone distribution.
DEPS := ../../../application/skills/get-openalex-contents ../../../application/skills/get-web-search-contents ../../../application/skills/get-web-contents
BUILD := dist/perform-literature-review

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	mkdir -p $(BUILD)/scripts
	cp SKILL.md $(BUILD)/
	cp -R references $(BUILD)/references
	cp -R .assets $(BUILD)/.assets
	cd scripts && find src -name '*.ts' ! -name '*.test.ts' ! -name '*_mock.ts' -exec sh -c 'mkdir -p ../$(BUILD)/scripts/$$(dirname {}) && cp {} ../$(BUILD)/scripts/{}' \;
	@for d in $(DEPS); do \
		name=$$(basename $$d); \
		mkdir -p $(BUILD)/dist/$$name; \
		if [ -f $$d/Makefile ]; then \
			$(MAKE) -C $$d build; \
			cp -R $$d/dist/$$name/. $(BUILD)/dist/$$name/; \
		else \
			cp $$d/SKILL.md $(BUILD)/dist/$$name/; \
		fi; \
		sed -i.bak "s#$$d/SKILL.md#dist/$$name/SKILL.md#g" $(BUILD)/SKILL.md && rm -f $(BUILD)/SKILL.md.bak; \
	done
	cd $(BUILD) && zip -rq ../perform-literature-review.zip .

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	$(MAKE) -C scripts lint

test: build
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	$(MAKE) -C scripts test
	@for name in get-openalex-contents get-web-search-contents get-web-contents; do \
		grep -q "dist/$$name/SKILL.md" $(BUILD)/SKILL.md || { echo "bundled link for $$name missing"; exit 1; }; \
		[ -f $(BUILD)/dist/$$name/SKILL.md ] || { echo "bundled $$name missing"; exit 1; }; \
	done
	@for f in review-template question-templates data-templates source-note-template; do \
		[ -f $(BUILD)/.assets/$$f.md ] || { echo "bundled template $$f missing"; exit 1; }; \
	done
	@$(MISE) $(TSX) $(BUILD)/scripts/src/adapters/cli/score.ts > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "bundled runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/perform-literature-review: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
