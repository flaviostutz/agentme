SHELL := /bin/bash
# only some systems, such as: make test-stress-huge APPS="cafe_loyalty saas_billing"
APPS ?=
# the library under test
LIB_SRC ?= $(abspath ../lib/src)
# generated applications and results, ignored by git
WORK ?= $(abspath ../.tmp/test-stress-huge)

all: test-stress-huge

install:
	$(MAKE) -C ../lib install

# about 2 hours for all 30 systems; not part of test
test-stress-huge: install
	LIB_SRC="$(LIB_SRC)" APPS="$(APPS)" ./run_all.sh "$(WORK)"

clean:
	rm -rf "$(WORK)/apps"

.PHONY: all install test-stress-huge clean
