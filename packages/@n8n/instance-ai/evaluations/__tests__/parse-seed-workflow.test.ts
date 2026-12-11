import { getSchemaBaseDirs, setSchemaBaseDirs } from '@n8n/workflow-sdk';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { evalDirs } = vi.hoisted(() => ({ evalDirs: { value: [] as string[] } }));

vi.mock('../harness/stub-services', () => ({
	resolveEvalNodeDefinitionDirs: () => evalDirs.value,
}));

import { parseSeedWorkflowCode } from '../harness/parse-seed-workflow';

// Compact seed code: short node types, no node versions.
const COMPACT_SEED = `import { workflow, node, trigger } from '@n8n/workflow-sdk';
const start = trigger('manualTrigger', 'Start');
const fetchData = node('httpRequest', 'Fetch Data', { url: 'https://example.com' });
export default workflow('seed', 'Seed').add(start).to(fetchData);`;

// The SDK owns the wording. It names the default version or the latest version.
const UNKNOWN_VERSION_ERROR =
	/cannot find the \w+ version of node type 'n8n-nodes-base\.manualTrigger'/;

describe('parseSeedWorkflowCode', () => {
	let definitionsDir: string;

	beforeEach(async () => {
		// The layout of `dist/node-definitions`: one file for each node version.
		definitionsDir = await mkdtemp(join(tmpdir(), 'seed-node-definitions-'));
		const nodesDir = join(definitionsDir, 'nodes', 'n8n-nodes-base');
		await mkdir(join(nodesDir, 'manualTrigger'), { recursive: true });
		await mkdir(join(nodesDir, 'httpRequest'), { recursive: true });
		await writeFile(join(nodesDir, 'manualTrigger', 'v1.ts'), '');
		await writeFile(join(nodesDir, 'httpRequest', 'v4.ts'), '');
		await writeFile(join(nodesDir, 'httpRequest', 'v42.ts'), '');
		evalDirs.value = [definitionsDir];
	});

	afterEach(async () => {
		setSchemaBaseDirs([]);
		await rm(definitionsDir, { recursive: true, force: true });
	});

	it('reads the node versions from the built node definitions', () => {
		const { workflow } = parseSeedWorkflowCode(COMPACT_SEED);

		expect(workflow.nodes.map((node) => [node.name, node.type, node.typeVersion])).toEqual([
			['Start', 'n8n-nodes-base.manualTrigger', 1],
			['Fetch Data', 'n8n-nodes-base.httpRequest', 4.2],
		]);
	});

	it('does not leave the node definition dirs set after the parse', () => {
		parseSeedWorkflowCode(COMPACT_SEED);

		expect(getSchemaBaseDirs()).toEqual([]);
	});

	it('keeps the dirs that the process already has', () => {
		const emptyDir = join(definitionsDir, 'empty');
		setSchemaBaseDirs([emptyDir]);

		// The eval dirs are not used, so the SDK cannot find a version.
		expect(() => parseSeedWorkflowCode(COMPACT_SEED)).toThrow(UNKNOWN_VERSION_ERROR);
		expect(getSchemaBaseDirs()).toEqual([emptyDir]);
	});

	it('still parses seed code that has an import line and explicit versions without the builds', () => {
		evalDirs.value = [];

		const { workflow } = parseSeedWorkflowCode(`import { workflow, trigger } from '@n8n/workflow-sdk';
const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
export default workflow('seed-id', 'Seed').add(start);`);

		expect(workflow.nodes.map((node) => [node.name, node.typeVersion])).toEqual([['Start', 1]]);
	});

	it('fails with the node type when the builds are missing and the code gives no version', () => {
		evalDirs.value = [];

		expect(() => parseSeedWorkflowCode(COMPACT_SEED)).toThrow(UNKNOWN_VERSION_ERROR);
	});
});
