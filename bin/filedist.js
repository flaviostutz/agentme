#!/usr/bin/env node
'use strict';
const { registerIndexSync } = require('xdrs-core');
// strips --index=false and syncs .xdrs/index.md after a successful install/update/remove
const args = registerIndexSync(process.argv.slice(2));
require('filedist').binpkg(__dirname, args);
