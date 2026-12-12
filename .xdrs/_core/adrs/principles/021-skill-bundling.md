---
name: _core-adr-policy-021-skill-bundling
description: Defines how a skill package, with scripts, its own package.json and lockfile, and dependencies on other skills, MAY be bundled into one standalone zip that still works after expansion, using only mechanical operations (copy, sed, zip, pinned install) through a per-skill Makefile, a bundle Makefile with an install target, and an expanded-bundle test. Use when packaging a skill for distribution outside the full xdrs-core package.
apply-to: Skill packages that need standalone distribution outside the full xdrs-core package
valid-from: 2026-09-19
---

# _core-adr-policy-021: Skill bundling

## Context and Problem Statement

Skills sometimes need to be distributed as standalone artifacts outside the full `xdrs-core` package. A skill may have scripts with their own `package.json` and lockfile, shared `.assets/` modules (see `_core-adr-policy-003`) and other skills as dependencies. Copying only `SKILL.md` breaks all of them. No shared bundling utility exists, so each skill's own build process resolves its dependencies; the same short pattern is duplicated across every bundling-enabled skill, an accepted tradeoff until a shared utility exists.

Question: how is such a skill packaged into one zip that still works after unzipping, without transforming code?

## Decision Outcome

**Optional per-skill `Makefile` that stages a self-contained `dist/<skill-name>/` folder and `dist/<skill-name>.zip`, with a bundle `Makefile` that installs dependencies after expansion**

A skill MAY add its own `Makefile` to become bundling-enabled. `make build` stages the skill and everything it needs in a local, gitignored `dist/` folder with exactly two top-level entries: `dist/<skill-name>/` (the skill's files, usable standalone) and `dist/<skill-name>.zip` (an archive of that folder). Inside the folder the skill's own resources stay flat and every bundled dependency sits in its own `dist/<dependency-name>/` subfolder, so nesting is `dist/<skill>/dist/<dep>/` and each skill stays self-contained with its own manifest and lockfile (no flattening, no deduplication across skills). Dependencies of the scripts travel as manifest plus lockfile, not as vendored `node_modules`: after unzipping, `make install` runs a frozen-lockfile production install in each skill's `scripts/`. Bundling and expansion use only mechanical operations (rule `12`). The mechanism is independent of the repository-level `.filedist-package.yml` flow that publishes whole XDRS packages.

### Details

#### 01-bundling-is-optional
A skill MAY opt into standalone bundling by adding its own `Makefile` with `build`, `test` and `clean` targets inside its own package folder (`skills/[skill-name]/Makefile`). Skills always consumed as part of the full `xdrs-core` package are not required to add one.

#### 02-dist-output-location
The bundling `Makefile` MUST stage the skill's unpacked files in `dist/<skill-name>/`, relative to the root of the skill's own package, and its archive at `dist/<skill-name>.zip`. `dist/` MUST NOT be committed: a `.gitignore` entry covering `dist` (a bare `dist` or `**/dist` line) MUST exist in the repository root `.gitignore` or in a `.gitignore` local to the skill package.

#### 03-works-without-bundling
A skill's `SKILL.md` MUST remain fully functional when consumed from its normal in-repo location, without ever running `make build`. `SKILL.md` MUST NOT hard-depend on `dist/` existing.

#### 04-selective-copy
`make build` MUST copy only what the skill needs to run:
- `SKILL.md`, the bundle `Makefile` (rule `13`), and whichever of `scripts/`, `references/` or `.assets/` the skill uses.
- For scripts, only runtime sources: no tests, mocks, fixtures, lint or test configuration, `.cache` or `node_modules`.
- For TypeScript scripts, `package.json` and `pnpm-lock.yaml`, copied unmodified, if and only if `package.json` declares a `"dependencies"` key. A skill without runtime dependencies ships neither, and its install step does nothing.
- Configuration the runner needs (for example `tsconfig.json`) only when it is self-contained: a file that extends or references a development dependency MUST NOT be copied.
- The specific shared modules and dependency skills the skill references.

The zip MUST NOT contain `node_modules`.

#### 05-preserve-relative-paths
Files of the skill's own package (`scripts/`, `references/`, its own `.assets/`) MUST be copied preserving their path relative to `SKILL.md`. Links that point outside the package are the exception, since the original target no longer sits at the same relative path. `build` MUST rewrite them with a mechanical `sed` substitution applied to `SKILL.md` and to every other copied `.md` file outside `dist/`:
- a link to a dependency skill becomes `dist/<dependency-name>/SKILL.md` (relative from `dist/<skill>/`);
- a link to a shared module of the sibling `skills/.assets/` folder becomes `.assets/shared/<file>`, and the module is copied there.

The substitution matches the original relative path as a substring, so the same command rewrites links written from nested folders such as `references/` (`../../.assets/x.md` becomes `../.assets/shared/x.md`). Links to documents that are not skills (for example policies) are left unchanged: they cannot resolve inside a bundle and are reported as informational by rule `15`.

#### 06-recursive-delegation
For every dependency skill in `DEPS`, `build` MUST stage it under `dist/<skill>/dist/<dependency-name>/`: when the dependency has its own bundling `Makefile`, run `$(MAKE) -C <dependency-path> build` first and copy the contents of its built `dist/<dependency-name>/` (not its zip) into place; otherwise create the folder and copy only the bare `SKILL.md`. The same shape in both cases keeps the bundle uniform, and because the copied subtree carries its own already-rewritten links, transitive dependencies resolve with no further rewriting. A dependency reached through several parents is copied once per parent. `build` MUST fail when two dependencies would share the same folder name. The worked example below shows the pattern.

#### 07-dependency-must-have-own-makefile
A skill listed as another skill's bundling dependency, and that has cross-skill references of its own, MUST have its own bundling `Makefile`; otherwise only its bare `SKILL.md` can be copied. Authors MUST self-check this when wiring a dependency; the expanded-bundle test (rule `15`) is the backstop.

#### 08-no-cycle-detection
Recursive delegation has no cycle detection. Authors MUST NOT introduce circular bundling dependencies between skills, since that causes unbounded recursive `make build` invocations.

#### 09-standard-targets
The bundling `Makefile` MUST expose `build`, `test` and `clean`, mirroring the repository root `Makefile` convention. `clean` MUST remove only its own `dist/`, not those of dependency skills. `test` MUST follow rule `15` and SHOULD cascade into each bundling-enabled dependency's own `test`.

#### 10-zip-artifact
`make build` SHOULD produce one zip of the complete `dist/<skill-name>/` tree, including bundled dependency folders, as `dist/<skill-name>.zip`, for example `cd dist/<skill> && zip -rq ../<skill>.zip . -x '*/node_modules/*'`.

#### 11-build-depends-on-clean
The `build` target MUST depend on `clean` (`build: clean`) so every build starts from a clean `dist/`.

#### 12-mechanical-operations-only
Bundling and expansion MUST use only mechanical operations: copying files, rewriting paths with `sed`, zip and unzip, and a pinned install command. They MUST NOT transform code: no JavaScript bundlers, minifiers, transpilers or source rewriting. Manifests and lockfiles are copied unmodified.

#### 13-bundle-makefile-install
Each bundling skill MUST keep a `bundle.mk` next to its `Makefile` that `build` copies unmodified to `dist/<skill>/Makefile`. All `bundle.mk` files MUST be byte-identical to the worked example below; the repository SHOULD check this mechanically. Its `install` target:
1. when `scripts/package.json` exists, runs `npx -y pnpm@<version> install --prod --frozen-lockfile --ignore-scripts` in `scripts/`, with `<version>` read from the `packageManager` field (and failing when absent);
2. then runs `make -C dist/<dependency> install` for every bundled dependency folder that has a `Makefile`.

Each skill installs only into its own `scripts/`. A skill with runtime dependencies MUST start its instructions with a preflight: when `scripts/node_modules` is missing, ask the user once, run `make install` in the skill's folder, and when `make` is missing halt printing the underlying install command. Its Runtime Requirements MUST state `make`, `npx` and the minimum Node major version. Dependencies that need lifecycle scripts are not supported by this mechanism. Python bundles (`uv`, `pyproject.toml`, `uv.lock`) are not covered yet.

#### 14-black-box-dependencies
A skill uses a bundled dependency only by activating it in a prose step; it MUST NOT depend on the dependency's internals. The only permitted reference from a skill's own files to anything inside `dist/<dependency>/` is the link to `dist/<dependency>/SKILL.md`. Its scripts MUST NOT execute, import or read another skill's files. Results come back as the dependency's outputs or run folder paths (`_core-adr-policy-023`). Every `DEPS` entry MUST be linked from `SKILL.md`, and a skill MUST NOT link another skill that is not in `DEPS`: mention it by plain name instead. Modules in the shared `skills/.assets/` folder MAY be shared as instruction modules (Markdown, templates) but MUST NOT contain executable scripts, which are copied into each skill instead.

#### 15-expanded-bundle-test
`make test` MUST build, unzip `dist/<skill>.zip` into a fresh temporary directory outside the repository, and fail on any of:
- a relative link that does not resolve and points inside the bundle or to another skill (`SKILL.md`, `.assets/`, `./` or `*/skills/*` targets); unresolved links to non-skill documents outside the skill only print an informational notice;
- a reference from a skill's own files into `dist/<dependency>/` other than its `SKILL.md`;
- a `DEPS` entry that is missing from the bundle or not linked;
- executable files under `.assets/shared/`;
- a failing `make install` run in the expanded bundle;
- a failing smoke command, which runs a script entry point from the expanded bundle and checks its exit code or output.

The test SHOULD cascade into dependency `test` targets (rule `09`).

### Worked example

Skill `Makefile` (parent with one dependency and one shared module; a skill with scripts also copies runtime sources and the manifest, see rule `04`; the test block repeats in every bundling skill):

```makefile
SHELL := /bin/bash
MISE := mise exec --
TSX := npx -y tsx@4.23.15
NAME := fixture-parent
BUILD := dist/$(NAME)

DEPS := ../fixture-leaf
SHARED := ../.assets/shared-note.md

.PHONY: build test clean

build: clean
	mkdir -p $(BUILD)/scripts
	cp SKILL.md $(BUILD)/
	cp bundle.mk $(BUILD)/Makefile
	cp -R references $(BUILD)/references
	@for s in $(SHARED); do \
		mkdir -p $(BUILD)/.assets/shared; cp $$s $(BUILD)/.assets/shared/; \
		find $(BUILD) -name '*.md' -not -path '$(BUILD)/dist/*' -exec sed -i.bak "s#$$s#.assets/shared/$$(basename $$s)#g" {} + && find $(BUILD) -name '*.bak' -delete; \
	done
	@for d in $(DEPS); do \
		name=$$(basename $$d); \
		[ ! -e $(BUILD)/dist/$$name ] || { echo "duplicate bundled dependency name $$name"; exit 1; }; \
		mkdir -p $(BUILD)/dist/$$name; \
		if [ -f $$d/Makefile ]; then \
			$(MAKE) -C $$d build; \
			cp -R $$d/dist/$$name/. $(BUILD)/dist/$$name/; \
		else \
			cp $$d/SKILL.md $(BUILD)/dist/$$name/; \
		fi; \
		find $(BUILD) -name '*.md' -not -path '$(BUILD)/dist/*' -exec sed -i.bak "s#$$d/SKILL.md#dist/$$name/SKILL.md#g" {} + && find $(BUILD) -name '*.bak' -delete; \
	done
	cd $(BUILD) && zip -rq ../$(NAME).zip . -x '*/node_modules/*'

test: build
	@set -e; R=$$PWD; T=$$(mktemp -d); trap 'rm -rf "$$T"' EXIT; unzip -q dist/fixture-parent.zip -d "$$T"; cd "$$T"; \
	for name in $(notdir $(DEPS)); do \
		grep -q "dist/$$name/SKILL.md" SKILL.md || { echo "bundled link for $$name missing"; exit 1; }; \
		[ -f dist/$$name/SKILL.md ] || { echo "bundled $$name missing"; exit 1; }; \
	done; \
	for f in $$(find . -name '*.md' -not -path '*/node_modules/*'); do \
		grep -o ']([^)]*)' "$$f" | sed 's/^](//;s/)$$//;s/#.*//' | while read -r l; do \
			case "$$l" in ''|http*|mailto:*|'<'*) continue;; esac; \
			[ -e "$$(dirname "$$f")/$$l" ] && continue; \
			case "$$l" in [!.]*|./*|.assets/*|*/SKILL.md|*/skills/*) echo "unresolved link in $$f: $$l"; exit 1;; esac; \
			echo "not bundled (informational): $$f -> $$l"; \
		done; \
	done; \
	for s in $$(find . -name SKILL.md -not -path '*/node_modules/*'); do \
		if grep -rnE 'dist/[A-Za-z0-9._-]+/' "$$(dirname "$$s")" --exclude-dir=dist --exclude-dir=node_modules --exclude=Makefile | grep -vE 'dist/[A-Za-z0-9._-]+/SKILL\.md'; then \
			echo "black-box violation: only dist/<dep>/SKILL.md may reference a bundled dependency"; exit 1; \
		fi; \
	done; \
	if find . -path '*/.assets/shared/*' \( -name '*.sh' -o -name '*.js' -o -name '*.ts' -o -name '*.py' \) | grep -q .; then echo "executable content in shared assets"; exit 1; fi; \
	cd "$$R"; $(MISE) $(MAKE) -C "$$T" install; \
	cd "$$R"; out=$$($(MISE) bash -c 'cd "$$0/dist/fixture-leaf" && $(TSX) scripts/src/hello.ts 120000' "$$T"); \
	[ "$$out" = "2m" ] || { echo "bundled dependency: expected 2m, got $$out"; exit 1; }; \
	test -f "$$T/.assets/shared/shared-note.md"

clean:
	rm -rf dist
```

`bundle.mk`, copied as `dist/<skill>/Makefile` (identical in every bundling skill):

```makefile
# Bundle Makefile (_core-adr-policy-021): copied unmodified to the root of an expanded bundle.
# `make install` installs the production dependencies of this skill and of every bundled dependency.
SHELL := /bin/bash

.PHONY: install

install:
	@if [ -f "$(CURDIR)/scripts/package.json" ]; then \
		v=$$(sed -n 's/.*"packageManager"[^"]*"pnpm@\([0-9][^"+]*\).*/\1/p' "$(CURDIR)/scripts/package.json"); \
		[ -n "$$v" ] || { echo "scripts/package.json needs \"packageManager\": \"pnpm@<version>\""; exit 1; }; \
		echo ">>> $(CURDIR): installing production dependencies with pnpm@$$v"; \
		(cd "$(CURDIR)/scripts" && npx -y pnpm@$$v install --prod --frozen-lockfile --ignore-scripts) || exit 1; \
	fi
	@for d in "$(CURDIR)"/dist/*/; do \
		if [ -f "$$d/Makefile" ]; then $(MAKE) -C "$$d" install || exit 1; fi; \
	done
```

The living example, including negative cases, is `examples/skill-bundling/` in the `xdrs-core` repository.

## References

- [_core-adr-policy-001 - XDRS standards](001-xdrs-standards.md)
- [_core-adr-policy-003 - Skill standards](003-skill-standards.md)
- [_core-adr-policy-008 - Policy structured standards](008-policy-structured-standards.md)
- [_core-adr-policy-023 - Skill runtime standards](023-skill-runtime-standards.md)
