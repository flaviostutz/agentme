SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15

# Bundling dependencies per _core-adr-policy-021 (skill-bundling): contents skills
# activated at runtime that must be resolvable from a standalone distribution.
DEPS := ../../../application/skills/get-github-contents ../../../application/skills/change-github-contents ../../../application/skills/get-azure-devops-contents ../../../application/skills/change-azure-devops-contents
BUILD := dist/resolve-pr-comments

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	mkdir -p $(BUILD)/scripts
	cp SKILL.md $(BUILD)/
	cp -R references $(BUILD)/references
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
	cd $(BUILD) && zip -rq ../resolve-pr-comments.zip .

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	$(MAKE) -C scripts lint

test: build
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	[ -f $(BUILD)/references/focus-card.md ] || { echo "bundled references/focus-card.md missing"; exit 1; }
	$(MAKE) -C scripts test
	@$(MISE) $(TSX) $(BUILD)/scripts/src/adapters/cli/update-section.ts --help > /dev/null 2>&1 || { echo "bundled runner: --help failed"; exit 1; }

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/resolve-pr-comments: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
