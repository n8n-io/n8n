import { RuleTester } from '@typescript-eslint/rule-tester';

import { NoDangerousFunctionsRule } from './no-dangerous-functions.js';

const ruleTester = new RuleTester();

ruleTester.run('no-dangerous-functions', NoDangerousFunctionsRule, {
	valid: [
		// `exec`/`spawn` not originating from `child_process` must not be flagged.
		{ name: 'regex exec', code: 'const match = /foo/.exec(input);' },
		{ name: 'regex exec via variable', code: 'regex.exec(input);' },
		{ name: 'unrelated exec member', code: 'db.exec("SELECT 1");' },
		{ name: 'unrelated spawn member', code: 'queue.spawn(job);' },
		{ name: 'locally declared exec', code: 'function exec() {} exec();' },
		// Importing without calling is fine.
		{ name: 'import without call', code: "import { exec } from 'child_process';" },
		// Non-dangerous members of the namespace import are fine.
		{
			name: 'non-dangerous namespace member',
			code: "import * as cp from 'child_process'; const p = cp.execPath;",
		},
		// `eval`/`Function` as identifier references (not calls) are fine.
		{ name: 'eval reference only', code: 'const f = eval;' },
		{ name: 'Function reference only', code: 'const F = Function;' },
		// Non-child_process module is irrelevant.
		{
			name: 'spawn from unrelated module',
			code: "import { spawn } from 'some-lib'; spawn('x');",
		},
		{
			name: 'destructured default from unrelated module',
			code: "const { exec = fallback } = require('some-lib'); exec('ls');",
		},
		// A local binding that shadows the module binding is a different value.
		{
			name: 'parameter shadows a required module',
			code: `
				const cp = require('child_process');
				function run(cp: { exec: (command: string) => void }) {
					cp.exec('echo x');
				}
			`,
		},
		{
			name: 'parameter shadows a namespace import',
			code: `
				import * as cp from 'child_process';
				function run(cp: { spawn: (command: string) => void }) {
					cp.spawn('ls');
				}
			`,
		},
		{
			name: 'parameter shadows a destructured function',
			code: `
				const { exec } = require('child_process');
				function run(exec: (command: string) => void) {
					exec('ls');
				}
			`,
		},
		// The key is known only at run time.
		{
			name: 'dynamic member key',
			code: "const cp = require('child_process'); cp[name]('ls');",
		},
	],
	invalid: [
		{
			name: 'SECURITY: eval call',
			code: "eval('1 + 1');",
			errors: [{ messageId: 'noEval' }],
		},
		{
			name: 'SECURITY: Function constructor with new',
			code: "const fn = new Function('return process');",
			errors: [{ messageId: 'noFunctionConstructor' }],
		},
		{
			name: 'SECURITY: Function constructor without new',
			code: "const fn = Function('return 1');",
			errors: [{ messageId: 'noFunctionConstructor' }],
		},
		{
			name: 'SECURITY: exec from child_process',
			code: "import { exec } from 'child_process'; exec('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: aliased exec from node:child_process',
			code: "import { exec as run } from 'node:child_process'; run('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: spawn from child_process',
			code: "import { spawn } from 'child_process'; spawn('ls', ['-la']);",
			errors: [{ messageId: 'noChildProcess', data: { name: 'spawn' } }],
		},
		{
			name: 'SECURITY: namespace execSync',
			code: "import * as cp from 'child_process'; cp.execSync('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'execSync' } }],
		},
		{
			name: 'SECURITY: default import spawnSync',
			code: "import childProcess from 'node:child_process'; childProcess.spawnSync('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'spawnSync' } }],
		},
		{
			name: 'SECURITY: destructured require execFile',
			code: "const { execFile } = require('child_process'); execFile('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'execFile' } }],
		},
		{
			name: 'SECURITY: namespace require fork',
			code: "const cp = require('node:child_process'); cp.fork('./worker.js');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'fork' } }],
		},
		{
			name: 'SECURITY: require made by createRequire',
			code: `
				import { createRequire } from 'node:module';
				const require = createRequire(import.meta.url);
				const cp = require('child_process');
				cp.exec('ls');
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: inline require exec',
			code: "require('child_process').exec('echo x');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: inline require spawn from node:child_process',
			code: "require('node:child_process').spawn('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'spawn' } }],
		},
		{
			name: 'SECURITY: computed member of awaited dynamic import',
			code: `
				async function run() {
					(await import('child_process'))['exec']('echo x');
				}
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: destructured awaited dynamic import',
			code: `
				async function run() {
					const { execSync } = await import('node:child_process');
					execSync('ls');
				}
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'execSync' } }],
		},
		{
			name: 'SECURITY: computed member of required module',
			code: "const cp = require('child_process'); cp['exec']('echo x');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: computed member of namespace import',
			code: "import * as cp from 'child_process'; cp[`spawn`]('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'spawn' } }],
		},
		{
			name: 'SECURITY: destructured require with a string key',
			code: "const { 'exec': run } = require('child_process'); run('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: destructured require with a default value',
			code: "const { exec = fallback } = require('child_process'); exec('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: aliased destructured require with a default value',
			code: "const { exec: run = fallback } = require('child_process'); run('ls');",
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: destructured awaited dynamic import with a default value',
			code: `
				async function run() {
					const { exec = fallback } = await import('child_process');
					exec('ls');
				}
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: aliased destructured awaited dynamic import with a default value',
			code: `
				async function run() {
					const { exec: start = fallback } = await import('child_process');
					start('ls');
				}
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: call before the require declaration',
			code: `
				function run() {
					cp.exec('ls');
				}
				const cp = require('child_process');
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: tsc output of a named import call',
			code: `
				const child_process_1 = require("child_process");
				(0, child_process_1.exec)('ls');
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'exec' } }],
		},
		{
			name: 'SECURITY: tsc output of a namespace import',
			code: `
				const cp = __importStar(require("child_process"));
				cp.execSync('ls');
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'execSync' } }],
		},
		{
			name: 'SECURITY: tsc output of a default import',
			code: `
				const child_process_1 = __importDefault(require("child_process"));
				child_process_1.default.spawn('ls');
			`,
			errors: [{ messageId: 'noChildProcess', data: { name: 'spawn' } }],
		},
	],
});
