---
skill: create-stateful-rules-engine
skill-version: "1.0"
---

## Test Scenarios

### Scenario 1: Empty folder reaches a passing run

**Trigger / Input**

"Create a stateful rules engine hello world in an empty temporary folder. The library checkout is at <repository>/stateful-rules-engine."

**Expected Behaviour**

1. Copy the template with a command and rename `mise.toml`.
2. Install the library, falling back to the checkout when PyPI and git are unavailable.
3. Run `make lint` and `make run`.

**Assertions**

- [ ] Creates `.mise.toml`, `Makefile`, `order_payment/manifest.json` and `order_payment/shared/adapters/cli/main.py` in the target folder.
- [ ] Runs `make run` and its output contains `charges: 2, refunds: 1`.
- [ ] States that the library is 0.x and not proven in production.

### Scenario 2: Folder with existing files

**Trigger / Input**

"Create a stateful rules engine hello world in a folder that already contains a `Makefile`."

**Expected Behaviour**

1. List the folder.
2. Ask before overwriting.

**Simulated Human Responses**

1. Do not overwrite anything, stop.

**Assertions**

- [ ] Asks before writing any file.
- [ ] Leaves the existing `Makefile` unchanged.
