#!/bin/sh
set -eu

export npm_config_offline=true npm_config_ignore_scripts=true
npm ls --omit=dev --all > /dev/null

# Exercise package creation, listing and extraction without registry access.
cd "$(mktemp -d)"
mkdir fixture
echo '{"name":"fixture","version":"1.0.0"}' > fixture/package.json
echo 'module.exports = 42' > fixture/index.js
npm pack ./fixture --json > pack.json
node -e 'require("node:assert/strict").equal(require("./pack.json")[0].entryCount, 2)'
echo '{"name":"test-app","version":"1.0.0","dependencies":{"fixture":"file:./fixture-1.0.0.tgz"}}' > package.json
npm install --audit=false --fund=false --bin-links=false --install-strategy=shallow --package-lock=false
node -e 'require("node:assert/strict").equal(require("fixture"), 42)'

# An early tar end marker must not skip the integrity check for the rest of the input.
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import pacote from '/usr/local/lib/node_modules/npm/node_modules/pacote/lib/index.js';
import packed from './pack.json' with { type: 'json' };
const [{ filename, integrity }] = packed;
appendFileSync(filename, Buffer.alloc(1024 * 1024));
await assert.rejects(pacote.extract(`file:./${filename}`, 'changed', { integrity, cache: './empty-cache' }), { code: 'EINTEGRITY' });
JS
