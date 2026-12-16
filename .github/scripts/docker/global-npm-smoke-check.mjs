#!/usr/bin/env node

// The Alpine and Debian base images have no Node or npm. Run these checks
// in the final n8n images as root, so the test can write a global module.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const run = (file, args) => execFileSync(file, args, { cwd: '/', encoding: 'utf8' }).trim();

// The cloud launch and the AppArmor profile use this path.
assert.equal(run('node', ['-p', 'process.execPath']), '/usr/local/bin/node');

// Modules that npm installs globally must load from outside the install directory.
const moduleDir = path.join(run('npm', ['root', '-g']), 'base-smoke-module');
mkdirSync(moduleDir);
try {
	writeFileSync(path.join(moduleDir, 'index.js'), 'module.exports = 42;');
	assert.equal(run('node', ['-p', 'require("base-smoke-module")']), '42');
} finally {
	rmSync(moduleDir, { recursive: true, force: true });
}

console.log(`Global npm module loaded (${process.arch}, node ${process.version}).`);
