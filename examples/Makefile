SHELL := /bin/bash
MISE := mise exec --

clean:
	@echo ">>> ./examples: $@"
	@rm -rf output node_modules

test: build
	@echo ">>> ./examples: $@"

	# core preset checks
	$(MISE) pnpm exec agentme install --output ./output --presets core
	test -e output/AGENTS.md
	test -e output/.xdrs/_core/adrs/principles/002-policy-standards.md
	test -e output/.xdrs/agentme/edrs/application/skills/select-relevant-xdrs/SKILL.md
	test ! -e output/.xdrs/agentme/edrs/application/002-coding-best-practices.md
	$(MISE) pnpm exec agentme check --output ./output --presets core
	# root index is generated automatically (xdrs-core index sync); agentme scope has no index.md in core preset
	test -e output/.xdrs/index.md
	grep -q "### _core" output/.xdrs/index.md
	! grep -q "### agentme" output/.xdrs/index.md

	# basic preset checks
	rm -rf output
	$(MISE) pnpm exec agentme install --output ./output --presets basic
	test -e output/AGENTS.md
	test -e output/.xdrs/index.md
	test -e output/.xdrs/_core/adrs/principles/002-policy-standards.md
	$(MISE) pnpm exec agentme check --output ./output --presets basic
	grep -q "### _core" output/.xdrs/index.md
	grep -q "(agentme/index.md)" output/.xdrs/index.md
	! grep -q "agentme-core" output/.xdrs/index.md

	# opting out of the root index sync
	rm -rf output
	$(MISE) pnpm exec agentme install --output ./output --presets basic --index=false
	test ! -e output/.xdrs/index.md

	# install all agentme presets
	$(MISE) pnpm exec agentme install --output ./output
	test -e output/AGENTS.md
	test -e output/.xdrs/_core/adrs/principles/002-policy-standards.md
	$(MISE) pnpm exec agentme check --output ./output

	# opt-in reference preset: core + agentme + the stateful rules engine scope
	rm -rf output
	$(MISE) pnpm exec agentme install --output ./output --presets stateful-rules-engine
	test -e output/AGENTS.md
	test -e output/.xdrs/agentme/index.md
	test -e output/.xdrs/agentme-ref-stateful-rules-engine/index.md
	test -e output/.xdrs/agentme-ref-stateful-rules-engine/edrs/application/skills/create-stateful-rules-engine/.assets/template/order_payment/shared/adapters/cli/main.py
	grep -q "(agentme-ref-stateful-rules-engine/index.md)" output/.xdrs/index.md
	$(MISE) pnpm exec agentme check --output ./output --presets stateful-rules-engine
	rm -rf output
	$(MISE) pnpm exec agentme install --output ./output --presets basic
	test ! -e output/.xdrs/agentme-ref-stateful-rules-engine

	# AUTOMATIC CLEANUP OF PREVIOUSLY EXTRACTED PRESETS
	rm -rf output
	# basic preset checks
	$(MISE) pnpm exec agentme install --output ./output --presets basic
	test -e output/AGENTS.md
	test -e output/.xdrs/index.md
	test -e output/.xdrs/_core/adrs/principles/002-policy-standards.md
	$(MISE) pnpm exec agentme check --output ./output --presets basic

	# core preset checks (should remove the previous managed files from basic preset)
	$(MISE) pnpm exec agentme install --output ./output --presets core
	test -e output/AGENTS.md
	test -e output/.xdrs/_core/adrs/principles/002-policy-standards.md
	test -e output/.xdrs/agentme/edrs/application/skills/select-relevant-xdrs/SKILL.md
	test ! -e output/.xdrs/agentme/edrs/application/002-coding-best-practices.md
	$(MISE) pnpm exec agentme check --output ./output --presets core

	# present because of previous extractions (it's not managed)
	test -e output/.xdrs/index.md


build: clean install
	@echo ">>> ./examples: $@"

install:
	@echo ">>> ..: build"
	$(MAKE) -C .. build
	# replace the dependency with the local package
	@echo ">>> ./examples: $@"
	$(MISE) pnpm add agentme@file:../dist/agentme-0.0.1.tgz
	$(MISE) pnpm install

