---
name: agentme
description: Curated library of XDRs and skills encoding best practices for AI coding agents across JavaScript, Go, and Python projects.
scope-type: standard
follows: agentme-core
apply-to: AI coding agents and developers adopting agentme engineering standards.
valid-from: 2025-01-01
---

# agentme Scope Overview

## Overview

The `agentme` scope is a curated library of XDRs and skills encoding best practices for AI coding agents. It covers architectural, engineering, and tooling decisions relevant to AI-assisted software development and is intended for consumption by external projects.

## Content

### What this scope covers

The `agentme` scope provides opinionated, reusable guidance on how to scaffold, build, test, and ship software projects. It targets AI coding agents and human developers who want consistent, high-quality defaults across JavaScript, Go, and Python projects. It also provides business decisions for software development project management (epics, features, user stories). It also covers red-team stress testing of any system (`conduct-redteam-tests`). It also covers GDPR compliance for applications: an applicability declaration (or explicit opt-out), privacy-by-design architecture, consent UX, storage and retention, runbooks, and a `review-gdpr` audit skill. It also provides scholarly literature reviews as secondary research (`perform-literature-review`, with the OpenAlex adapter `get-openalex-contents`). It also defines the eight-phase business and software lifecycle (Ideation to Operate, Improve and Retire) with roles, RACI, control framework and gate approvals, and the practices for using XDRS as the single source of truth for a solution throughout those phases.

All content in this scope is published and consumed by external projects. Changes must be clear, backwards-compatible where possible, and thoroughly reviewed before merging.

### Architectural decisions

The `agentme` ADRs cover architectural decisions such as the computational environments (`sbx`, `dev`, `tst`, `acc`, `prd`) and how they may depend on each other. See the full list in the [ADRs Index](adrs/index.md).

### Engineering decisions

The `agentme` EDRs cover project tooling and structure for each supported language, CLI standards, monorepo layout, CI/CD pipelines, and observability. See the full list in the [EDRs Index](edrs/index.md).

### Business decisions

The `agentme` BDRs cover software development project management practices: how to organize and track epics, features, and user stories using XDRS initiative documents. See the full list in the [BDRs Index](bdrs/index.md).

## Type Indexes

- [ADRs Index](adrs/index.md) - Architectural decisions for computational environments
- [EDRs Index](edrs/index.md) - Engineering decisions for coding best practices and project tooling
- [BDRs Index](bdrs/index.md) - Business decisions for software development project management
