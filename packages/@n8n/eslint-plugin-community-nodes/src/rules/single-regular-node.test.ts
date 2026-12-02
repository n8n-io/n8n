import { RuleTester } from '@typescript-eslint/rule-tester';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';

import { SingleRegularNodeRule } from './single-regular-node.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-single-regular-node-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

function writeFile(filePath: string, content: string) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
}

/** A node source with the given description properties, and optional extra code */
const nodeSource = (className: string, descriptionProperties: string, extra = '') => `
import type { INodeType, INodeTypeDescription } from 'n8n-workflow';
${extra}
export class ${className} implements INodeType {
	description: INodeTypeDescription = {
		displayName: '${className}',
		name: '${className.toLowerCase()}',
		version: 1,
		properties: [],
		${descriptionProperties}
	};
}
`;

const regular = (className: string) =>
	nodeSource(className, "group: ['transform'], inputs: ['main'], outputs: ['main'],");

/**
 * Writes a package to disk, since the rule reads "n8n.nodes" and the node
 * files from there. The node files are keyed by the registered path
 * (`dist/nodes/Foo/Foo.node.js`), and are written as TypeScript sources
 * unless the content is for a published package
 */
function createPackage(sources: Record<string, string>, registered = Object.keys(sources)) {
	const packageDir = join(fixturesDir, `package-${++packageCount}`);
	const packageJson = JSON.stringify({ name: 'n8n-nodes-example', n8n: { nodes: registered } });
	writeFile(join(packageDir, 'package.json'), packageJson);
	for (const [registeredPath, source] of Object.entries(sources)) {
		writeFile(
			join(packageDir, registeredPath.replace(/^dist\//, '').replace(/\.js$/, '.ts')),
			source,
		);
	}
	return { filename: join(packageDir, 'package.json'), code: packageJson };
}

const node = (name: string) => `dist/nodes/${name}/${name}.node.js`;

const ruleTester = new RuleTester();

ruleTester.run('single-regular-node', SingleRegularNodeRule, {
	valid: [
		{
			name: 'one regular node',
			...createPackage({ [node('Foo')]: regular('Foo') }),
		},
		{
			name: 'a regular node and a trigger named like one',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('FooTrigger')]: regular('FooTrigger'),
			}),
		},
		{
			name: 'a regular node and a trigger in the trigger group',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Events')]: nodeSource(
					'Events',
					"group: ['trigger'], inputs: [], outputs: ['main'],",
				),
			}),
		},
		{
			name: 'a regular node and a node that receives webhooks',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Hook')]: nodeSource('Hook', "group: ['transform'], webhooks: [],"),
			}),
		},
		{
			name: 'a regular node and a node that polls',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Poller')]: nodeSource('Poller', "group: ['transform'], polling: true,"),
			}),
		},
		{
			name: 'a regular node and AI nodes that use the AI node SDK',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					"import { supplyModel } from '@n8n/ai-node-sdk';",
				),
				[node('Memory')]: nodeSource(
					'Memory',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					"import { logWrapper } from '@n8n/ai-node-sdk';",
				),
			}),
		},
		{
			name: 'a regular node and an AI node with only non-main outputs',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: [], outputs: ['ai_languageModel'],",
				),
			}),
		},
		{
			name: 'two triggers and no regular node',
			...createPackage({
				[node('FooTrigger')]: regular('FooTrigger'),
				[node('BarTrigger')]: regular('BarTrigger'),
			}),
		},
		{
			name: 'a node whose file is missing is not counted',
			...createPackage({ [node('Foo')]: regular('Foo') }, [node('Foo'), node('Missing')]),
		},
		{
			name: 'a node file without a description is not counted',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Odd')]: 'export class Odd {}\n',
			}),
		},
		(() => {
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [node('Foo'), node('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			writeFile(
				join(packageDir, node('Foo')),
				`"use strict";
class Foo {
    constructor() {
        this.description = { displayName: 'Foo', name: 'foo', version: 1, group: ['transform'], properties: [] };
    }
}
exports.Foo = Foo;
`,
			);
			writeFile(
				join(packageDir, node('Bar')),
				`"use strict";
class Bar {
    constructor() {
        this.description = { displayName: 'Bar', name: 'bar', version: 1, group: ['trigger'], properties: [] };
    }
}
exports.Bar = Bar;
`,
			);
			return {
				name: 'a published package with a compiled node and a compiled trigger',
				filename: join(packageDir, 'package.json'),
				code: packageJson,
			};
		})(),
		{
			name: 'a package without registered nodes',
			filename: join(fixturesDir, 'no-nodes', 'package.json'),
			code: '{ "name": "n8n-nodes-example" }',
		},
		{
			name: 'a file that is not a package.json is ignored',
			filename: 'some-config.json',
			code: '{ "n8n": { "nodes": ["a.node.js", "b.node.js"] } }',
		},
	],
	invalid: [
		{
			name: 'two regular nodes',
			...createPackage({ [node('Foo')]: regular('Foo'), [node('Bar')]: regular('Bar') }),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'three regular nodes next to a trigger',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Bar')]: regular('Bar'),
				[node('Baz')]: regular('Baz'),
				[node('FooTrigger')]: regular('FooTrigger'),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '3' } }],
		},
		{
			name: 'two regular nodes next to an AI node',
			...createPackage({
				[node('Foo')]: regular('Foo'),
				[node('Bar')]: regular('Bar'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: [], outputs: ['ai_languageModel'],",
				),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		(() => {
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [node('Foo'), node('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			for (const name of ['Foo', 'Bar']) {
				writeFile(
					join(packageDir, node(name)),
					`"use strict";
class ${name} {
    constructor() {
        this.description = { displayName: '${name}', name: '${name.toLowerCase()}', version: 1, properties: [] };
    }
}
exports.${name} = ${name};
`,
				);
			}
			return {
				name: 'a published package with two compiled nodes',
				filename: join(packageDir, 'package.json'),
				code: packageJson,
				errors: [{ messageId: 'multipleRegularNodes' as const, data: { count: '2' } }],
			};
		})(),
	],
});
