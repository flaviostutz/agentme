SHELL := /bin/bash

# Bundling dependencies per _core-adr-policy-021 (skill-bundling): skills activated at runtime
# that must be resolvable from a standalone distribution.
DEPS := ../refine-plan-mode
BUILD := dist/optimize-skill

.PHONY: build lint test clean

build: clean
	@echo ">>> .xdrs/agentme/edrs/principles/skills/optimize-skill: $@"
	mkdir -p $(BUILD)/scripts
	cp SKILL.md $(BUILD)/
	cd scripts && find src -name '*.ts' ! -name '*.test.ts' ! -name '*_mock.ts' -exec sh -c 'mkdir -p ../$(BUILD)/scripts/$$(dirname {}) && cp {} ../$(BUILD)/scripts/{}' \;
	@for d in $(DEPS); do \
		name=$$(basename $$d); \
		mkdir -p $(BUILD)/dist/$$name; \
		if [ -f $$d/Makefile ]; then \
			$(MAKE) -C $$d build; \
			cp -R $$d/dist/$$name/. $(BUILD)/dist/$$name/; \
		else \
			cp $$d/SKILL.md $(BUILD)/dist/$$name/; \
			[ ! -d $$d/references ] || cp -R $$d/references $(BUILD)/dist/$$name/references; \
		fi; \
		sed -i.bak "s#$$d/SKILL.md#dist/$$name/SKILL.md#g" $(BUILD)/SKILL.md && rm -f $(BUILD)/SKILL.md.bak; \
	done
	cd $(BUILD) && zip -rq ../optimize-skill.zip .

lint:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/optimize-skill: $@"
	$(MAKE) -C scripts lint

test: build
	@echo ">>> .xdrs/agentme/edrs/principles/skills/optimize-skill: $@"
	$(MAKE) -C scripts test
	@for name in refine-plan-mode; do \
		grep -q "dist/$$name/SKILL.md" $(BUILD)/SKILL.md || { echo "bundled link for $$name missing"; exit 1; }; \
		[ -f $(BUILD)/dist/$$name/SKILL.md ] || { echo "bundled $$name missing"; exit 1; }; \
	done
	@npx -y tsx@4.23.15 $(BUILD)/scripts/src/adapters/cli/analyze.ts --bogus > /dev/null 2>&1; rc=$$?; \
		if [ $$rc -ne 2 ]; then echo "bundled runner: expected exit 2, got $$rc"; exit 1; fi

clean:
	@echo ">>> .xdrs/agentme/edrs/principles/skills/optimize-skill: $@"
	rm -rf dist
	$(MAKE) -C scripts clean
