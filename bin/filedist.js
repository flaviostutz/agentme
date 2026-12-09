#!/usr/bin/env node
'use strict';
const { registerIndexSync } = require('xdrs-core');

// the consumer's .xdrs/index.md is synced after install/update/remove, unless --index=false
require('filedist').binpkg(__dirname, registerIndexSync(process.argv.slice(2)));
