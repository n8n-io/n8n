import { RuleTester } from '@typescript-eslint/rule-tester';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { ValidCodexFileRule } from './valid-codex-file.js';
import { readNodeIdentity } from '../utils/index.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-valid-codex-file-node-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

/**
 * Writes a package to disk, since the rule reads "n8n.nodes" and the node
 * files from there
 */
function createPackage(
	packageName: string,
	nodes: unknown,
	files: Record<string, string>,
): (relativePath: string) => string {
	const packageDir = join(fixturesDir, `package-${++packageCount}`);
	writeFile(
		join(packageDir, 'package.json'),
		JSON.stringify({ name: packageName, n8n: { nodes } }),
	);
	for (const [relativePath, content] of Object.entries(files)) {
		writeFile(join(packageDir, relativePath), content);
	}
	return (relativePath) => join(packageDir, relativePath);
}

function writeFile(filePath: string, content: string) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
}

const nodeSource = (className: string, name: string) => nodeSourceWithName(className, `'${name}'`);

/** A node whose description `name` is the given expression */
const nodeSourceWithName = (className: string, nameExpression: string) => `
import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

export class ${className} implements INodeType {
	description: INodeTypeDescription = {
		displayName: '${className}',
		name: ${nameExpression},
		group: ['transform'],
		inputs: [],
		outputs: ['main'],
		properties: [],
	};
}
`;

/** `tsc` output for a node class */
const compiledNode = (className: string, name: string) => `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.${className} = void 0;
class ${className} {
    constructor() {
        this.description = {
            displayName: '${className}',
            name: '${name}',
            properties: [],
        };
    }
}
exports.${className} = ${className};
`;

const codex = (node?: string) =>
	JSON.stringify({ node, nodeVersion: '1.0', codexVersion: '1.0', resources: {} });

/**
 * The Luma package from a source checkout: an action node and a trigger,
 * registered by their compiled paths
 */
function lumaPackage(actionCodex?: string, triggerCodex?: string, packageName = 'n8n-nodes-luma') {
	const file = createPackage(
		packageName,
		['dist/nodes/Luma/Luma.node.js', 'dist/nodes/LumaTrigger/LumaTrigger.node.js'],
		{
			'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
			'nodes/Luma/Luma.node.json': codex(actionCodex),
			'nodes/LumaTrigger/LumaTrigger.node.ts': nodeSource('LumaTrigger', 'lumaTrigger'),
			'nodes/LumaTrigger/LumaTrigger.node.json': codex(triggerCodex),
		},
	);
	return {
		action: { filename: file('nodes/Luma/Luma.node.json'), code: codex(actionCodex) },
		trigger: {
			filename: file('nodes/LumaTrigger/LumaTrigger.node.json'),
			code: codex(triggerCodex),
		},
	};
}

/**
 * A package whose source was renamed to `luma` after the last build, so
 * "dist" still holds `oldLuma`
 */
function staleDistPackage(sourceCodex: string, distCodex: string) {
	const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
		'dist/nodes/Luma/Luma.node.js': compiledNode('Luma', 'oldLuma'),
		'dist/nodes/Luma/Luma.node.json': codex(distCodex),
		'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
		'nodes/Luma/Luma.node.json': codex(sourceCodex),
	});
	return {
		source: { filename: file('nodes/Luma/Luma.node.json'), code: codex(sourceCodex) },
		dist: { filename: file('dist/nodes/Luma/Luma.node.json'), code: codex(distCodex) },
	};
}

const ruleTester = new RuleTester();

ruleTester.run('valid-codex-file: node', ValidCodexFileRule, {
	valid: [
		{
			name: 'action node',
			...lumaPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.lumaTrigger').action,
		},
		{
			name: 'trigger node',
			...lumaPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.lumaTrigger').trigger,
		},
		{
			name: 'scoped package',
			...lumaPackage(
				'@acme/n8n-nodes-luma.luma',
				'@acme/n8n-nodes-luma.lumaTrigger',
				'@acme/n8n-nodes-luma',
			).trigger,
		},
		(() => {
			const code = codex('n8n-nodes-luma.lumaTrigger');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/LumaTrigger/LumaTrigger.node.js'], {
				'dist/nodes/LumaTrigger/LumaTrigger.node.js': compiledNode('LumaTrigger', 'lumaTrigger'),
				'dist/nodes/LumaTrigger/LumaTrigger.node.json': code,
			});
			return {
				name: 'published package with a compiled node',
				filename: file('dist/nodes/LumaTrigger/LumaTrigger.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', [], {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'codex of a node missing from "n8n.nodes"',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma.anything');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'only the package prefix is checked when the node file is missing',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma.anything');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': nodeSourceWithName('Luma', '123'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'only the package prefix is checked when the name is not a string',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
		{
			name: 'source codex judged by the source node when "dist" is stale',
			...staleDistPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.oldLuma').source,
		},
		{
			name: 'dist codex judged by the compiled node',
			...staleDistPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.oldLuma').dist,
		},
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', ['../Luma.node.js'], {
				'Luma.node.json': code,
			});
			return {
				name: '"n8n.nodes" entry outside the package',
				filename: file('Luma.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', 123, {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'malformed non-array "n8n.nodes" does not crash',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', 'dist/nodes/Luma/Luma.node.js', {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'malformed string "n8n.nodes" does not crash',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
		{
			name: 'unrelated JSON file',
			filename: 'package.json',
			code: codex('n8n-nodes-luma'),
		},
		(() => {
			const code = codex('n8n-nodes-luma.luma');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': `
					import { overrides } from './overrides';
					export class Luma {
						description = {
							defaultVersion: 1,
							...overrides,
							displayName: 'Luma',
							name: 'luma',
							version: 3,
							properties: [],
						};
					}
				`,
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'version that an unresolved spread can override with defaultVersion',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
			};
		})(),
	],
	invalid: [
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage(
				'n8n-nodes-luma',
				['dist/nodes/LumaTrigger/LumaTrigger.node.cjs'],
				{
					'dist/nodes/LumaTrigger/LumaTrigger.node.cjs': compiledNode('LumaTrigger', 'lumaTrigger'),
					'dist/nodes/LumaTrigger/LumaTrigger.node.json': code,
				},
			);
			return {
				name: 'the codex of a .cjs node',
				filename: file('dist/nodes/LumaTrigger/LumaTrigger.node.json'),
				code,
				errors: [{ messageId: 'wrongNode' as const }],
				output: codex('n8n-nodes-luma.lumaTrigger'),
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': nodeSourceWithName('Luma', '123'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'package name only when the name is not a string',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'wrongNode' as const }],
				output: null,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma.other');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': `
					const identity = { displayName: 'Luma', name: 'luma' };
					export class Luma { description = { ...identity, version: 1, properties: [] }; }
				`,
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'node name from a spread variable',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'wrongNode' as const }],
				output: codex('n8n-nodes-luma.luma'),
			};
		})(),
		{
			name: 'source codex with the stale name from "dist"',
			...staleDistPackage('n8n-nodes-luma.oldLuma', 'n8n-nodes-luma.oldLuma').source,
			errors: [
				{
					messageId: 'wrongNode' as const,
					data: { actual: 'n8n-nodes-luma.oldLuma', expected: 'n8n-nodes-luma.luma' },
				},
			],
			output: codex('n8n-nodes-luma.luma'),
		},
		{
			name: 'dist codex with the name from the source',
			...staleDistPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.luma').dist,
			errors: [
				{
					messageId: 'wrongNode' as const,
					data: { actual: 'n8n-nodes-luma.luma', expected: 'n8n-nodes-luma.oldLuma' },
				},
			],
			output: codex('n8n-nodes-luma.oldLuma'),
		},
		{
			name: 'package name only',
			...lumaPackage('n8n-nodes-luma', 'n8n-nodes-luma').trigger,
			errors: [
				{
					messageId: 'wrongNode',
					data: { actual: 'n8n-nodes-luma', expected: 'n8n-nodes-luma.lumaTrigger' },
				},
			],
			output: codex('n8n-nodes-luma.lumaTrigger'),
		},
		{
			name: 'scoped package name only',
			...lumaPackage('@acme/n8n-nodes-luma', '@acme/n8n-nodes-luma', '@acme/n8n-nodes-luma').action,
			errors: [{ messageId: 'wrongNode' }],
			output: codex('@acme/n8n-nodes-luma.luma'),
		},
		{
			name: 'trigger reusing the action node name',
			...lumaPackage('n8n-nodes-luma.luma', 'n8n-nodes-luma.luma').trigger,
			errors: [{ messageId: 'wrongNode' }],
			output: codex('n8n-nodes-luma.lumaTrigger'),
		},
		{
			name: 'class name instead of the description name',
			...lumaPackage('n8n-nodes-luma.Luma', 'n8n-nodes-luma.LumaTrigger').trigger,
			errors: [{ messageId: 'wrongNode' }],
			output: codex('n8n-nodes-luma.lumaTrigger'),
		},
		{
			name: 'wrong package prefix',
			...lumaPackage('n8n-nodes-other.luma', 'n8n-nodes-other.lumaTrigger').action,
			errors: [{ messageId: 'wrongNode' }],
			output: codex('n8n-nodes-luma.luma'),
		},
		{
			name: 'missing node field',
			...lumaPackage(undefined, undefined).trigger,
			errors: [{ messageId: 'missingNode', data: { expected: 'n8n-nodes-luma.lumaTrigger' } }],
			output: `{"node": "n8n-nodes-luma.lumaTrigger",${codex().slice(1)}`,
		},
		(() => {
			const code = `${codex().slice(0, -1)},"categories":["Development"]}`;
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'missing node field next to other fields',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'missingNode' as const }],
				output: `{"node": "n8n-nodes-luma.luma",${code.slice(1)}`,
			};
		})(),
		(() => {
			const code = '{\n\t"nodeVersion": "1.0",\n\t"codexVersion": "1.0",\n\t"resources": {}\n}\n';
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'missing node field in a formatted codex',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'missingNode' as const }],
				output:
					'{\n\t"node": "n8n-nodes-luma.luma",\n\t"nodeVersion": "1.0",\n\t"codexVersion": "1.0",\n\t"resources": {}\n}\n',
			};
		})(),
		(() => {
			const code = codex();
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'missing node field when the node file is missing',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'missingNode' as const }],
				output: null,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', ['dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'package name only when the node file is missing',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [{ messageId: 'wrongNode' as const }],
				output: null,
			};
		})(),
		(() => {
			const code = codex('n8n-nodes-luma');
			const file = createPackage('n8n-nodes-luma', [123, null, 'dist/nodes/Luma/Luma.node.js'], {
				'nodes/Luma/Luma.node.ts': nodeSource('Luma', 'luma'),
				'nodes/Luma/Luma.node.json': code,
			});
			return {
				name: 'non-string entries in "n8n.nodes" are ignored instead of crashing',
				filename: file('nodes/Luma/Luma.node.json'),
				code,
				errors: [
					{
						messageId: 'wrongNode' as const,
						data: { actual: 'n8n-nodes-luma', expected: 'n8n-nodes-luma.luma' },
					},
				],
				output: codex('n8n-nodes-luma.luma'),
			};
		})(),
	],
});

describe('readNodeIdentity', () => {
	it('reads the description name, not the class name', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'LumaTrigger.node.ts': nodeSource('LumaTrigger', 'lumaTrigger'),
		});
		expect(readNodeIdentity(file('LumaTrigger.node.ts')).name).toBe('lumaTrigger');
	});

	it('reads the name from a versioned node base description', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				export class Luma extends VersionedNodeType {
					constructor() {
						const baseDescription = { displayName: 'Luma', name: 'luma', defaultVersion: 2 };
						super({}, baseDescription);
					}
				}
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts')).name).toBe('luma');
	});

	it('reads a description built from spread variables', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const identity = { displayName: 'Luma', name: 'luma' };
				const versions = { version: [1, 2] } as const;
				export class Luma { description = { ...identity, ...versions }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: 2 });
	});

	it('lets a property after a spread override it', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const base = { displayName: 'Luma', name: 'luma' };
				const legacy = { version: 1 };
				export class Luma { description = { ...base, ...legacy, version: 3 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts')).version).toBe(3);
	});

	it('does not follow a spread variable that is declared more than once', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				function helper() { const base = { name: 'other' }; return base; }
				const base = { name: 'luma' };
				export class Luma { description = { ...base, displayName: 'Luma', version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: null, version: null });
	});

	it('follows a spread variable that spreads another variable', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const identity = { name: 'luma' };
				const base = { ...identity, displayName: 'Luma' };
				export class Luma { description = { ...base, version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: 1 });
	});

	it('stops at spread variables that spread each other', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const first = { ...second, name: 'luma' };
				const second = { ...first, displayName: 'Luma' };
				export class Luma { description = { ...first, version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: null });
	});

	it('reads a deep chain of repeated spreads', () => {
		const chain = Array.from(
			{ length: 40 },
			(_, level) => `const level${level + 1} = { ...level${level}, ...level${level} };`,
		).join('\n');
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const level0 = { name: 'luma' };
				${chain}
				export class Luma { description = { ...level40, displayName: 'Luma', version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: 1 });
	});

	it('does not follow a spread of an imported value', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				import { identity } from './identity';
				export class Luma { description = { ...identity, displayName: 'Luma', version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: null, version: null });
	});

	it('does not read a value that a later unresolved spread can replace', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				import { overrides } from './overrides';
				const base = { name: 'luma', version: 1 };
				export class Luma {
					description = { ...base, ...overrides, displayName: 'Luma', properties: [] };
				}
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: null, version: null });
	});

	it('does not read version when an unresolved spread can set defaultVersion', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				import { overrides } from './overrides';
				export class Luma {
					description = { defaultVersion: 2, ...overrides, displayName: 'Luma', name: 'luma', version: 3 };
				}
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: null });
	});

	it('reads defaultVersion that follows an unresolved spread', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				import { overrides } from './overrides';
				export class Luma {
					description = { ...overrides, displayName: 'Luma', name: 'luma', version: 3, defaultVersion: 2 };
				}
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: 'luma', version: 2 });
	});

	it('does not follow a spread of a let variable', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				let base = { name: 'luma' };
				base = { name: 'other' };
				export class Luma { description = { ...base, displayName: 'Luma', version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts'))).toEqual({ name: null, version: null });
	});

	it('ignores objects that are not a node description', () => {
		const file = createPackage('n8n-nodes-luma', [], {
			'Luma.node.ts': `
				const option = { name: 'Create', value: 'create' };
				export class Luma { description = { displayName: 'Luma', name: 'luma', version: 1 }; }
			`,
		});
		expect(readNodeIdentity(file('Luma.node.ts')).name).toBe('luma');
	});
});
