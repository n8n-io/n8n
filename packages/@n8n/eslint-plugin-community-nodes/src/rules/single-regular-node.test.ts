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

/**
 * A node source with the given description properties, optional extra code
 * before the class, and optional members in the class
 */
const nodeSource = (className: string, descriptionProperties: string, extra = '', members = '') => `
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
	${members}
}
`;

const regular = (className: string) =>
	nodeSource(className, "group: ['transform'], inputs: ['main'], outputs: ['main'],");

/**
 * Writes a package to disk, since the rule reads "n8n.nodes" and the node
 * files from there. The node files are keyed by the registered path
 * (`dist/nodes/Slack/Slack.node.js`), and are written as TypeScript sources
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
			...createPackage({ [node('Slack')]: regular('Slack') }),
		},
		{
			name: 'a regular node and a trigger named like one',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('SlackTrigger')]: regular('SlackTrigger'),
			}),
		},
		{
			name: 'a regular node and a .cjs trigger named like one',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				'dist/nodes/SlackTrigger/SlackTrigger.node.cjs': regular('SlackTrigger'),
			}),
		},
		{
			name: 'a regular node and a trigger in the trigger group',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Events')]: nodeSource(
					'Events',
					"group: ['trigger'], inputs: [], outputs: ['main'],",
				),
			}),
		},
		{
			name: 'a regular node and a node that receives webhooks',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Hook')]: nodeSource('Hook', "group: ['transform'], webhooks: [],"),
			}),
		},
		{
			name: 'a regular node and a node that polls',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Poller')]: nodeSource('Poller', "group: ['transform'], polling: true,"),
			}),
		},
		{
			name: 'a regular node and a node that implements trigger()',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Events')]: nodeSource(
					'Events',
					"group: ['transform'],",
					'',
					'async trigger() { return {}; }',
				),
			}),
		},
		{
			name: 'a regular node and a node that implements poll()',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Poller')]: nodeSource(
					'Poller',
					"group: ['transform'],",
					'',
					'async poll() { return null; }',
				),
			}),
		},
		{
			name: 'a regular node and a node with webhookMethods',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Hook')]: nodeSource(
					'Hook',
					"group: ['transform'],",
					'',
					'webhookMethods = { default: {} };',
				),
			}),
		},
		{
			name: 'a regular node and a compiled node that assigns webhookMethods',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Hook')]: `"use strict";
class Hook {
    constructor() {
        this.description = { displayName: 'Hook', name: 'hook', version: 1, properties: [] };
        this.webhookMethods = { default: {} };
    }
}
exports.Hook = Hook;
`,
			}),
		},
		{
			name: 'a regular node and a compiled AI node that requires the AI node SDK',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Model')]: `"use strict";
const ai_node_sdk_1 = require("@n8n/ai-node-sdk");
class Model {
    constructor() {
        this.description = { displayName: 'Model', name: 'model', version: 1, properties: [] };
    }
}
exports.Model = Model;
`,
			}),
		},
		{
			name: 'a regular node and AI nodes that use the AI node SDK',
			...createPackage({
				[node('Slack')]: regular('Slack'),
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
			name: 'a regular node and an AI node that re-exports from the AI node SDK',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					"export { supplyModel } from '@n8n/ai-node-sdk';",
				),
			}),
		},
		{
			name: 'a regular node and an AI node that loads the AI node SDK with import()',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					"const loadSdk = async () => await import('@n8n/ai-node-sdk');",
				),
			}),
		},
		{
			name: 'a regular node and an AI node with only non-main outputs',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Model')]: nodeSource(
					'Model',
					"group: ['transform'], inputs: [], outputs: ['ai_languageModel'],",
				),
			}),
		},
		{
			name: 'a regular node and an AI sub-node with an AI input',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Retriever')]: nodeSource(
					'Retriever',
					"group: ['transform'], inputs: [NodeConnectionTypes.AiVectorStore], outputs: [NodeConnectionTypes.AiRetriever],",
					"import { NodeConnectionTypes } from 'n8n-workflow';",
				),
			}),
		},
		{
			name: 'a regular node and a webhook trigger without a main input',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Hook')]: nodeSource(
					'Hook',
					"group: ['transform'], inputs: [], outputs: ['main'], webhooks: [],",
				),
			}),
		},
		{
			name: 'two triggers and no regular node',
			...createPackage({
				[node('SlackTrigger')]: regular('SlackTrigger'),
				[node('BarTrigger')]: regular('BarTrigger'),
			}),
		},
		{
			name: 'a node whose file is missing is not counted',
			...createPackage({ [node('Slack')]: regular('Slack') }, [node('Slack'), node('Missing')]),
		},
		{
			name: 'a node file without a description is not counted',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Odd')]: 'export class Odd {}\n',
			}),
		},
		{
			name: 'a node file that cannot be parsed is not counted',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Broken')]: `${regular('Broken')}\nexport class {`,
			}),
		},
		(() => {
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [node('Slack'), node('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			writeFile(
				join(packageDir, node('Slack')),
				`"use strict";
class Slack {
    constructor() {
        this.description = { displayName: 'Slack', name: 'slack', version: 1, group: ['transform'], properties: [] };
    }
}
exports.Slack = Slack;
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
		(() => {
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [node('Slack'), node('SlackTool')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			writeFile(
				join(packageDir, node('Slack')),
				`"use strict";
class Slack {
    constructor() {
        this.description = { displayName: 'Slack', name: 'slack', version: 1, group: ['transform'], inputs: ['main'], outputs: ['main'], properties: [] };
    }
}
exports.Slack = Slack;
`,
			);
			writeFile(
				join(packageDir, node('SlackTool')),
				`"use strict";
const n8n_workflow_1 = require("n8n-workflow");
class SlackTool {
    constructor() {
        this.description = { displayName: 'Slack Tool', name: 'slackTool', version: 1, group: ['transform'], inputs: [], outputs: [n8n_workflow_1.NodeConnectionTypes.AiTool], properties: [] };
    }
}
exports.SlackTool = SlackTool;
`,
			);
			return {
				name: 'a published package with a compiled node and a compiled AI tool',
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
			...createPackage({ [node('Slack')]: regular('Slack'), [node('Bar')]: regular('Bar') }),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'a mention of the AI node SDK in a comment or a string is not an import',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Bar')]: nodeSource(
					'Bar',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					"// This node does not use @n8n/ai-node-sdk\nconst note = '@n8n/ai-node-sdk';",
				),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'a poll() of a helper class does not make the node a trigger',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Bar')]: nodeSource(
					'Bar',
					"group: ['transform'], inputs: ['main'], outputs: ['main'],",
					'class PollingClient { async poll() { return null; } }',
				),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'two action nodes with a main input and webhooks for send-and-wait',
			...createPackage({
				[node('Slack')]: nodeSource(
					'Slack',
					"group: ['transform'], inputs: ['main'], outputs: ['main'], webhooks: [],",
				),
				[node('Bar')]: nodeSource(
					'Bar',
					"group: ['transform'], inputs: [NodeConnectionTypes.Main], outputs: [NodeConnectionTypes.Main], webhooks: [],",
					"import { NodeConnectionTypes } from 'n8n-workflow';",
				),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'a node with main and AI tool outputs is a regular node',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Bar')]: nodeSource(
					'Bar',
					"group: ['transform'], inputs: [], outputs: ['main', 'ai_tool'],",
				),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '2' } }],
		},
		{
			name: 'three regular nodes next to a trigger',
			...createPackage({
				[node('Slack')]: regular('Slack'),
				[node('Bar')]: regular('Bar'),
				[node('Baz')]: regular('Baz'),
				[node('SlackTrigger')]: regular('SlackTrigger'),
			}),
			errors: [{ messageId: 'multipleRegularNodes', data: { count: '3' } }],
		},
		{
			name: 'two regular nodes next to an AI node',
			...createPackage({
				[node('Slack')]: regular('Slack'),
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
				n8n: { nodes: [node('Slack'), node('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			for (const name of ['Slack', 'Bar']) {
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
		(() => {
			const cjsNode = (name: string) => `dist/nodes/${name}/${name}.node.cjs`;
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [cjsNode('Slack'), cjsNode('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			for (const name of ['Slack', 'Bar']) {
				writeFile(join(packageDir, `nodes/${name}/${name}.node.cts`), regular(name));
			}
			return {
				name: 'two regular .cts nodes before the first build',
				filename: join(packageDir, 'package.json'),
				code: packageJson,
				errors: [{ messageId: 'multipleRegularNodes' as const, data: { count: '2' } }],
			};
		})(),
		(() => {
			const cjsNode = (name: string) => `dist/nodes/${name}/${name}.node.cjs`;
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			const packageJson = JSON.stringify({
				name: 'n8n-nodes-example',
				n8n: { nodes: [cjsNode('Slack'), cjsNode('Bar')] },
			});
			writeFile(join(packageDir, 'package.json'), packageJson);
			for (const name of ['Slack', 'Bar']) {
				writeFile(
					join(packageDir, `nodes/${name}/${name}.node.cjs`),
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
				name: 'two regular .cjs sources that the build copies to dist',
				filename: join(packageDir, 'package.json'),
				code: packageJson,
				errors: [{ messageId: 'multipleRegularNodes' as const, data: { count: '2' } }],
			};
		})(),
	],
});
