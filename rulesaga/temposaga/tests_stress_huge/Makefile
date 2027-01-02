SHELL := /bin/bash
# other systems than the default ones, or all, such as: make test-stress-huge APPS="cafe_loyalty saas_billing"
APPS ?=
# seconds one test may take; bigger ones of its kind are then skipped
LIMIT ?= 60
# what runs the rules: regorus, opa or regopy
ENGINE ?= regorus
# sessions on a Temporal server go to a folder of their own
TEMPORAL_WORK ?= $(abspath ../../.tmp/test-stress-huge-temporal)
# generated applications and results, ignored by git
WORK ?= $(abspath ../../.tmp/test-stress-huge)

all: test-stress-huge

install:
	$(MAKE) -C ../.. install

# hours for all 30 systems; not part of test
test-stress-huge: install test-stress-huge-ladder
	APPS="$(APPS)" LIMIT="$(LIMIT)" ENGINE="$(ENGINE)" ./run_all.sh "$(WORK)"

# one dimension at a time, until a step is cut off
test-stress-huge-ladder: install
	LIMIT="$(LIMIT)" ENGINE="$(ENGINE)" ./run_ladder.sh "$(WORK)"

# every system as a session on a Temporal test server
test-stress-huge-temporal: install
	APPS="$(APPS)" LIMIT="$(LIMIT)" ENGINE="$(ENGINE)" ./run_temporal.sh "$(TEMPORAL_WORK)"

clean:
	rm -rf "$(WORK)/apps" "$(TEMPORAL_WORK)/apps"

.PHONY: all install test-stress-huge test-stress-huge-ladder test-stress-huge-temporal clean
