SHELL := /bin/bash
# other systems than the default ones, or all, such as: make test-stress-huge APPS="cafe_loyalty saas_billing"
APPS ?=
# seconds one test may take; bigger ones of its kind are then skipped
LIMIT ?= 60
# what runs the rules: regorus, opa or regopy
ENGINE ?= regorus
# generated applications and results, ignored by git
WORK ?= $(abspath ../../.tmp/test-stress-huge-rules)

all: test-stress-huge

install:
	$(MAKE) -C ../.. install

# the rules of all 30 systems; not part of test
test-stress-huge: install test-stress-huge-ladder
	APPS="$(APPS)" LIMIT="$(LIMIT)" ENGINE="$(ENGINE)" ./run_all.sh "$(WORK)"

# one dimension at a time, until a step is cut off
test-stress-huge-ladder: install
	LIMIT="$(LIMIT)" ENGINE="$(ENGINE)" ./run_ladder.sh "$(WORK)"

# no timing: are all rules processed, with the right results?
test-stress-huge-verify: install
	APPS="$(APPS)" ENGINE="$(ENGINE)" ./run_verify.sh "$(WORK)"

clean:
	rm -rf "$(WORK)/apps"

.PHONY: all install test-stress-huge test-stress-huge-ladder test-stress-huge-verify clean
