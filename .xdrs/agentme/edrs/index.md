# agentme EDRs Index

Engineering decisions specific to the agentme project: a curated library of XDRs and skills encoding best practices for AI coding agents.

Propose changes via pull request. All changes must be verified for clarity and non-conflict before merging.

## Principles

Foundational standards, principles, and guidelines.

- [compile-skill-bundle](principles/skills/compile-skill-bundle/SKILL.md) - **Compile skill bundle** — Compiles a skill with the dependencies it declares (`deps-skills`, `deps-scripts`, `deps-res`, `deps-bin`) into one flat folder and zip (prefixed file names, one generated Pre-flight, bundling.json with git references, no bundler), verifies it against the sources, and checks those declarations across the repository. *(skill)*
- [create-svg-design](principles/skills/create-svg-design/SKILL.md) - **Create SVG design** — Creates or reviews SVG graphics (diagrams, infographics, charts, covers) for articles, READMEs and research: brief, audience-driven palette and style, A4-like canvas, render-and-critique loop with screenshots, final approval.
- [optimize-skill](principles/skills/optimize-skill/SKILL.md) - **Optimize a skill** — Run right after a skill finishes: measures that run from the session log (script digest) and chat, finds wasted tokens, round trips and trigger misses across 18 categories, reviews the skill against skill policies, filters proposals for generality, and hands the approved ones to refine-plan-mode. *(skill)*
- [propose-actions](principles/skills/propose-actions/SKILL.md) - **Propose actions** — Turns one or more `findings.json` files into grouped, grounded actions with a computed severity and urgency (`actions.json`, `chat.md`, `actions.md`) following agentme-edr-021. *(skill)*
- [perform-literature-review](principles/skills/perform-literature-review/SKILL.md) - **Perform literature review** — Runs a reproducible scholarly literature review as secondary research: approved protocol, OpenAlex and optional grey-literature search, screening, citation snowballing, scripted scores weighting normalized citation impact and quality, PRISMA-style counts, a concept and stance matrix with scripted consensus labels (established, emerging, contested, marginal), and an IMRAD review with APA citations. Complex themes branch into a resumable graph of child reviews. *(skill)*
- [refine-plan-mode](principles/skills/refine-plan-mode/SKILL.md) - **Refine plan mode** — MANDATORY skill for ANY planning activity (plan, design, propose, outline, draft, brainstorm, architect). Read and follow in full before any execution begins. Must be read from XDRS even when not in `.agents/skills`. *(skill)*
- [refine-user-story](principles/skills/refine-user-story/SKILL.md) - **Refine user stories** — Refine, elaborate, study or develop the contents of a user story used to create a unit of work for an agile team. Researches the workspace first so it asks as few questions as possible, adapts to who is answering (business or technical), writes the story from what the solution's user experiences, parks unanswerable questions as owner-tagged Pending Questions so another role can resume later, and optionally writes the refined story back to its source. Takes a description or one URL (GitHub issue, Azure DevOps work item, public web page). *(skill)*
- [research-topic](principles/skills/research-topic/SKILL.md) - **Research a topic** — Takes a vague idea or problem and researches it in gated phases: frames the real problem and intention, maps the landscape and why it stayed unsolved, builds MECE pillars, tests falsifiable hypotheses against checked web sources including contradicting evidence, evolves them over rounds, optionally explores solutions, and ends with a proposal draft shown in chat. Findings carry source tags and model-only claims never count as evidence. *(skill)*
- [resolve-pr-comments](principles/skills/resolve-pr-comments/SKILL.md) - **Resolve PR comments** — Helps the OWNER of a pull request work through comments left by others: fetches every comment (GitHub or Azure DevOps) from its URL, tracks them in a local file, and walks through triaging each one (reply, won't-fix, fix) at a human-chosen automation level -- from fully automatic to fully guided, with fine-grained free-text control over the mix -- while syncing back to the provider always stays its own explicitly confirmed step. A hands-on, mutating workflow to answer feedback and land fixes -- not a code-review skill. Delegates provider reads to `get-<provider>-contents` and writes to `change-<provider>-contents`. *(skill)*
- [agentme-edr-001](principles/001-deferred-work-tracking.md) - **Deferred work tracking** - `TODO.md` convention (repository and monorepo module roots) for tracking deferred, out-of-scope, or postponed work: entry format, numbering, lifecycle, and merge rules
- [agentme-edr-003](principles/003-hitl-question-content.md) - **HITL question content** - Content of every agent question to a human: short title with context, options with consequences, a "(recommended)" prefix, self-contained text, and one question-UI layout for all skills (key question as title, details in the message)
- [agentme-edr-005](principles/005-skill-scripts-and-composition.md) - **Skill scripts and composition** - LLM for judgement, scripts for calculations, bulk data and financial steps; scripts only in TypeScript (tsx) or Python (uv) with uniform Makefile/mise tooling; native-first dependencies; skills activate other skills through prose steps, and share stdlib-only scripts only through a library that holds only code two or more skills use skill declared in `metadata.deps-scripts`; templates leave SKILL.md only when the skill exceeds 2600 words and the block exceeds 400
- [agentme-edr-006](principles/006-flat-skill-bundling.md) - **Flat skill bundling** - Compile a skill with the dependencies it declares through the core `deps-skills`, `deps-scripts`, `deps-res` and `deps-bin` keys into one flat zippable folder by mechanical copy and rename (no bundler), with `bundling.json` git references, one merged generated Pre-flight and verification against the source
- [agentme-edr-012](principles/012-continuous-xdr-enrichment.md) - **Continuous xdr improvement policy** - Promote recurring delivery lessons into reusable XDRs
- [agentme-edr-016](principles/016-cross-language-module-structure.md) - **Cross-language module structure** - Organize modules consistently across supported languages
- [agentme-edr-017](principles/017-skill-testing.md) - **skill testing** - Mandates a `SKILL.test.md` co-located with every skill in scopes that follow agentme; defines test scenario format (trigger, expected behaviour, assertions) and requires execution before merging any skill change *(includes skill: [run-skill-tests](application/skills/run-skill-tests/SKILL.md))*
- [agentme-edr-018](principles/018-svg-visual-design-standards.md) - **SVG visual design standards** - A4-like canvas, importance-proportional type, KARP principles, audience-driven palette, accessibility and a render-and-critique process for SVG assets; Mermaid readability in light and dark themes
- [agentme-edr-019](principles/019-policies-as-automated-checks-and-agent-context.md) - **Policies as automated checks and agent context** - Structured rule blocks, loading the whole extends chain, running reviews at phase gates and skills for evidence
- [agentme-edr-020](principles/020-skill-chat-and-report-output.md) - **Skill chat and report output** - Skills with a central output over 400 words or tables over 10 records render `chat.md`, `report.md` and `report.json` mechanically, print `chat.md` unchanged with links at top and bottom, cap it at `<3000 words`, number every listed item, link its title to the line of its section in `report.md`, follow one list-screen layout (columns, summary, warnings, links), write only relative local links (to the repository root in `chat.md`, to its own folder in `report.md`), link the index of `report.md` to its details with anchors and test it
- [agentme-edr-021](principles/021-findings-and-actions-standard.md) - **Findings and actions standard** - `findings.json`, `actions.json`, `action-hints.json` and `published.json` share one envelope, `field_meta`, vocabulary and fixed values, assumed and sensitive attributes, halt rules and per-skill `--config`, validated by `skill-commons`, so producers, propose and publish skills chain freely
- [agentme-edr-022](principles/022-skill-security-and-quality-standard.md) - **Skill security and quality standard** - Rules for skills mapped to SkillSpector static pattern IDs: exact pins, no remote code execution, declared `permissions`, safe script code, honest instructions, baseline hygiene, OSV egress and labelled coverage; scanned by the skill `check-skillinspector-findings` *(includes skill: [check-skillinspector-findings](principles/skills/check-skillinspector-findings/SKILL.md))*

## Articles

Synthetic views combining agentme XDRs and skills around a specific topic.

- [agentme-article-001](principles/articles/001-continuous-xdr-improvement.md) - **Continuous XDR improvement** (what an XDR is, when to write one, how to discuss it, how to organize it, workflow)
- [agentme-edr-article-001](application/articles/001-pragmatic-hexagonal-architecture-overview.md) - **Pragmatic hexagonal architecture overview** - Visual overview of the External, Adapters and Application layers

## Application

Language and framework-specific tooling and project structure.

- [agentme-edr-121](application/121-coding-best-practices.md) - **Coding best practices** - Keep files small, tests nearby, and docs synchronized
- [agentme-edr-122](application/122-unit-test-requirements.md) - **Unit test requirements** - Define minimum unit-test coverage and naming expectations
- [agentme-edr-123](application/123-error-handling.md) - **Error handling** - Standardize explicit errors, logging, and propagation rules
- [agentme-edr-124](application/124-secrets-management.md) - **Secrets management** - Handle secrets securely using native keychains and cloud secret managers
- [agentme-edr-125](application/125-coding-abstraction-practices.md) - **Coding abstraction practices** - Define when abstractions are justified and when they must be inlined
- [agentme-edr-127](application/127-external-system-adapter-skills.md) - **External system adapter skills** - Priority-ordered approach, two-stage confirmation before mutations, and one `get-`/`change-<system>-contents` skill pair per system with per-resource TypeScript scripts
- [get-github-contents](application/skills/get-github-contents/SKILL.md) - **Get GitHub contents** — Reads GitHub PR metadata and comments and issues (with attachments and links) via the `gh` CLI; owns authentication and checkout. *(skill)*
- [change-github-contents](application/skills/change-github-contents/SKILL.md) - **Change GitHub contents** — Replies to PR comments, posts general comments, resolves review threads, comments on, updates and creates issues via `gh`, idempotent and verified by read-back. *(skill)*
- [get-azure-devops-contents](application/skills/get-azure-devops-contents/SKILL.md) - **Get Azure DevOps contents** — Reads Azure DevOps PR metadata, thread comments, work items (with attachments and links) and YAML pipelines (search by repo or project URL, runs, timelines, logs, approvals, Environments and deployment records) via `az`; owns authentication and checkout. *(skill)*
- [change-azure-devops-contents](application/skills/change-azure-devops-contents/SKILL.md) - **Change Azure DevOps contents** — Replies in PR threads, posts general comments, sets thread status, comments on, updates and creates work items via `az rest`, idempotent and verified by read-back. *(skill)*
- [publish-actions-to-azure-devops](application/skills/publish-actions-to-azure-devops/SKILL.md) - **Publish actions to Azure DevOps** — Publishes an `actions.json` as Azure DevOps work items with confirmations, dedup and resync, and writes `published.json` (agentme-edr-021). *(skill)*
- [get-web-contents](application/skills/get-web-contents/SKILL.md) - **Get web contents** — Reads any web page into plain text with a credential-less HTTP read, detects login walls and JavaScript-rendered pages, and retries in a browser through `open-browser-playwright`. *(skill)*
- [get-openalex-contents](application/skills/get-openalex-contents/SKILL.md) - **Get OpenAlex contents** — Reads scholarly works from the OpenAlex API: searches and filtered lists (including references and citing works), single works by id or DOI with plain-text abstracts, and the request budget; optional API key from the OS keychain. *(skill)*
- [get-web-search-contents](application/skills/get-web-search-contents/SKILL.md) - **Get web search contents** — Searches DuckDuckGo or Google in a visible browser through `open-browser-playwright` and returns ranked results plus the engine's AI summary as leads, with a per-run search cap, engine fallback and no CAPTCHA bypass. *(skill)*
- [agentme-edr-128](application/128-browser-automation-foundation.md) - **Browser automation foundation** - Single foundation skill opens every browser; `get-<system>-contents` skills pass their own CDP port and attach to it *(includes skill: [open-browser-playwright](application/skills/open-browser-playwright/SKILL.md))*
- [agentme-edr-129](application/129-external-request-fair-use.md) - **External request fair use** - Cap skill-driven calls to external servers at 2 requests per second per host, stricter limits win, relax only when the user asks, enforced by a per-skill throttle
- [agentme-edr-130](application/130-aggregates-and-contexts.md) - **Aggregates and contexts** - Organize code by aggregate root with its own app and adapters, a structured shared folder, and contexts for large modules
- [agentme-edr-131](application/131-outbound-integration-calls.md) - **Outbound integration calls** - Sync and async calls to external systems, idempotency, unknown outcomes, timeouts, retry profiles, durable workflows and sagas
- [agentme-edr-132](application/132-webhooks-and-async-completion.md) - **Webhooks and async completion** - Authenticated queue-first webhooks, deduplication, correlation, fallback polling, pending age and sending webhooks
- [agentme-edr-133](application/133-integration-resilience-and-operations.md) - **Integration resilience and operations** - Circuit breakers, load limits, degraded behaviour, dead letters, reconciliation, security, testing, observability and ownership
- [agentme-edr-134](application/134-adapter-lifecycle-contract.md) - **Adapter lifecycle contract** - One interface for interchangeable adapters: submit, poll, cancel, compensate, declared capabilities and seven result states
- [skill-commons](application/skills/skill-commons/SKILL.md) - **Skill commons** — Library skill with the stdlib-only throttle and rate-limit scripts of agentme-edr-129 and the findings, actions, action hints and published files standard of agentme-edr-021 (types, validator, builder, redaction), imported by other skills through `deps-scripts` and its `index.ts`. *(skill)*

### Language and framework tooling

- [agentme-edr-101](application/101-javascript-project-tooling.md) - **JavaScript project tooling and structure** - Scaffold JavaScript libraries with the standard toolchain *(includes skill: [create-javascript-project](application/skills/create-javascript-project/SKILL.md))*
- [agentme-edr-102](application/102-golang-project-tooling.md) - **Go project tooling and structure** - Scaffold Go CLIs and libraries with the standard layout *(includes skill: [create-golang-project](application/skills/create-golang-project/SKILL.md))*
- [agentme-edr-103](application/103-python-project-tooling.md) - **Python project tooling and structure** - Scaffold Python packages and CLIs with the standard layout *(includes skill: [create-python-project](application/skills/create-python-project/SKILL.md))*
- [agentme-edr-104](application/104-cli-tool-standards.md) - **CLI tool standards** - Define command UX and behavior for CLI tools
- [agentme-edr-105](application/105-monetary-calculation-precision.md) - **Monetary calculation precision** - Exact decimal arithmetic for money, tiers where float is acceptable, and how float use is recorded
- [agentme-edr-126](application/126-pragmatic-hexagonal-architecture.md) - **Pragmatic hexagonal architecture** - Organize application layers as External/Adapters/Application with practical coupling rules and four structure levels
- [select-relevant-xdrs](application/skills/select-relevant-xdrs/SKILL.md) - **Select relevant XDRs**

### AI development

Standards for building LLM, Agent, and Workflow components.

- [agentme-edr-141](application/141-ai-llm-development-standards.md) - **AI LLM development standards** - Standard framework (LangChain) and patterns for simple LLM calls with explicit configuration (no environment variables)
- [agentme-edr-142](application/142-ai-agents-development-standards.md) - **AI agents development standards** - Structural patterns for agents: framework selection, sandbox setup, naming conventions, composition, and system prompt structure
- [agentme-edr-143](application/143-ai-agents-quality-standards.md) - **AI agents implementation quality standards** - Tool definition patterns, error handling, observability, and unit testing for agents
- [agentme-edr-144](application/144-ai-workflow-development-standards.md) - **AI workflow development standards** - Standard toolchain (LangGraph), evaluation, and testing patterns for workflow projects
- [agentme-edr-145](application/145-ai-workflow-naming-conventions.md) - **AI workflow naming conventions** - Node suffix/prefix roles, state type and attribute naming, judge output schema, workflow class names, and cross-element coherence rules
- [agentme-edr-146](application/146-ai-agent-xdrs-knowledge-layer.md) - **AI agent XDRS knowledge layer** - How to integrate XDRS as the runtime source of truth for policies and skills in AI agents (apply only when the project explicitly uses XDRS)

### AI evaluation and testing

Standards for eval datasets, scripts, reports, and test type taxonomy.

- [agentme-edr-151](application/151-ai-eval-standards.md) - **AI eval core standards** - Eval folder structure and Makefile interface; LLM-as-judge binary scoring contract applicable to all AI tiers and test types
- [agentme-edr-152](application/152-ai-test-types-taxonomy.md) - **AI test types taxonomy** - Map AI eval labels to objectives; define Accuracy methods, datasets and execution constraints
- [agentme-edr-153](application/153-ai-eval-script.md) - **AI eval script** - eval.py requirements: entry-first loop, --type filtering, mock_fixtures wiring, human entries, threshold enforcement, and MLflow experiment conventions
- [agentme-edr-154](application/154-ai-eval-report-format.md) - **AI eval report format** - report-<type>.md template, Wilson score confidence interval, convergence analysis, and human-type checklist artifact
- [agentme-edr-155](application/155-ai-eval-repeatability.md) - **AI eval repeatability** - Repeatability test type: REPEAT_COUNT loop exception, semantic-similarity and LLM-as-judge scoring, repeatability_accuracy metric, report shape, and run cadence
- [agentme-edr-156](application/156-ai-eval-fairness-bias.md) - **AI eval fairness and bias** - Defines two distinct eval methodologies: fairness (per-entry policy stress-test, inline LLM-as-judge, fairness_accuracy); bias (EU Charter/GDPR protected-attribute group-comparison, deferred scoring, bias_accuracy); and six bias types as dataset-authoring guidance
- [agentme-edr-157](application/157-ai-a-b-testing.md) - **AI A/B testing** - Extends agentme-edr-407 for AI components: quality, cost and latency metrics, duration for noisy output, offline eval gate, controlled first group for high-impact decisions, and experiment fields in logs
- [agentme-edr-158](application/158-ai-performance-testing.md) - **AI performance testing** - Extends agentme-edr-306 for AI: latency, error rate, cost and integrity metrics, proxy fault simulation with optional LLM mocking, local semantic scoring, and offline scoring of recorded samples

### Privacy and data protection

GDPR engineering rules for applications that process personal data. The declaration contract is [agentme-adr-501](../adrs/governance/501-gdpr-applicability-and-declarations.md).

- [agentme-edr-161](application/161-consent-and-privacy-ux.md) - **Consent and privacy UX** - Explicit opt-in per purpose, equal choice, no trackers before consent, withdrawal as easy as giving, consent records, children
- [agentme-edr-162](application/162-personal-data-handling-in-code.md) - **Personal data handling in code** - Field tagging, verified data subject rights operations, least privilege and audit, no personal data in logs, URLs or prompts

## Data

Data layer implementation and data management decisions.

- [agentme-edr-201](data/201-ml-dataset-structure.md) - **ML dataset structure** - Standard folder layout and file conventions for ML datasets
- [agentme-edr-202](data/202-personal-data-storage-and-erasure.md) - **Personal data storage and erasure** - Field-level tagging, encryption and key separation, no production personal data outside prd, tested purge jobs, backups, export format

## Platform

Infrastructure implementation, delivery pipeline, and developer environment decisions.

- [agentme-edr-301](platform/301-monorepo-structure.md) - **Monorepo structure** - Standardize monorepo layout, tooling, and package boundaries *(includes skill: [monorepo-setup](platform/skills/monorepo-setup/SKILL.md))*
- [agentme-edr-302](platform/302-github-pipelines.md) - **GitHub CI/CD pipelines** - Define CI, release, publish and stage deploy workflows, tag format and prd approval gate
- [agentme-edr-303](platform/303-common-targets.md) - **Common development script names** - Reuse standard build, lint, test, deploy and undeploy target names and STAGE rules
- [agentme-edr-304](platform/304-tool-execution-and-scripting.md) - **Tool execution and scripting** - Run tools consistently across shells, Makefiles, and CI
- [agentme-edr-305](platform/305-environment-variable-configuration.md) - **Environment variable configuration files** - Manage non-secret configuration and feature flags with `.env` files, `.gitignore` rules, stage variants, and Makefile loading
- [agentme-edr-306](platform/306-performance-testing.md) - **Performance testing** - Six kinds (baseline, load, stress, spike, soak, resilience) in a `performance-<slug>` module with environment rules, thresholds and report files
- [agentme-edr-307](platform/307-environment-short-names.md) - **Environment short names** - Use sbx, dev, tst, acc, prd in STAGE, env files, resource names, tags and vendor endpoint config
- [agentme-edr-308](platform/308-iac-module-and-deployment.md) - **IaC module and deployment** - infra/ folder, STAGE plus ENV-var credentials only, typed stage config, CI-only deploys to tst, acc and prd
- [agentme-edr-309](platform/309-aws-cdk-typescript.md) - **AWS CDK with TypeScript** - CDK v2 layout in infra/, offline synth in build, cdk deploy, ts-node setup and Jest assertions
- [agentme-edr-310](platform/310-domain-registration-and-hostnames.md) - **Domain registration and hostnames** - Register base domains and name module hosts as module.stage.group.base-domain, prd without stage

## Governance

Contribution and collaboration standards shared across projects.

- [agentme-edr-501](governance/501-project-quality-standards.md) - **Project quality standards** - Require build, lint, and test verification before completion
- [agentme-edr-502](governance/502-contributing-guide-requirements.md) - **Contributing guide requirements** - Define the minimum structure for CONTRIBUTING guides
- [agentme-edr-503](governance/503-test-groups-and-release-flow.md) - **Test groups and release flow** - Classify objective types, AI affinity and reusable techniques; define four groups and UAT gates
- [agentme-edr-504](governance/504-gdpr-automated-checks.md) - **GDPR automated checks** - Deterministic hub check and full audit before release, finding severities, report *(includes skill: [review-gdpr](governance/skills/review-gdpr/SKILL.md))*
- [review-gdpr](governance/skills/review-gdpr/SKILL.md) - **Review GDPR** — Read-only GDPR audit of a whole application and its docs: applicability hub or opt-out, personal data discovery, consent, code, storage, retention and runbooks, with findings, fixes and declaration drafts. *(skill)*
- [agentme-edr-505](governance/505-red-team-stress-testing.md) - **Red-team stress testing** - Allowed targets, black-box attacks, probability x C-I-A ranking, abuse checklist, findings, fixes and regression tests *(includes skill: [conduct-redteam-tests](governance/skills/conduct-redteam-tests/SKILL.md))*
- [conduct-redteam-tests](governance/skills/conduct-redteam-tests/SKILL.md) - **Conduct red-team tests** — Ranks attack scenarios, tries to break a disposable instance through its interfaces, reports confidentiality, integrity and availability findings and fixes the approved ones in rounds. *(skill)*

## Operations

Production behavior and operational response decisions.

- [agentme-edr-401](operations/401-service-health-check-endpoint.md) - **Service health check endpoint** - Standard `/health` readiness and `/live` reachability endpoints for services
- [agentme-edr-402](operations/402-dora-metrics-framework.md) - **DORA metrics framework** - Per-service/team measurement, sub-metric composition, maturity tiers, and adoption order for DORA's four key metrics
- [agentme-edr-403](operations/403-dora-deployment-frequency.md) - **DORA deployment frequency** - Calculation, examples, and challenges for deploys-per-week, batch size, and automation ratio
- [agentme-edr-404](operations/404-dora-lead-time-for-changes.md) - **DORA lead time for changes** - Calculation, examples, and challenges for PR cycle time, review latency, deploy-pipeline time, and total lead time
- [agentme-edr-405](operations/405-dora-change-failure-rate.md) - **DORA change failure rate** - Calculation, examples, and challenges for hotfix/revert rate, incident-linked deploy rate, and escaped defect rate, including cross-team attribution
- [agentme-edr-406](operations/406-dora-time-to-restore-service.md) - **DORA time to restore service** - Calculation, examples, and challenges for total restore time, detection time, acknowledgement time, and resolution time
- [agentme-edr-407](operations/407-a-b-testing-in-production.md) - **A/B testing in production** - Plan before launch, sticky random audience split, feature-flag control, version tags in logs, flag-only rollback, and dated cleanup of the losing version
- [agentme-edr-408](operations/408-gdpr-runbooks.md) - **GDPR runbooks** - Required-content checklists for data subject request and breach runbooks, and drill evidence
