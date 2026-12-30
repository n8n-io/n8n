import path from 'node:path';

import { findOutOfDate } from '../check';
import { loadProperties } from '../contract';
import { generate } from '../generate';
import { N8N_NODE_CONFIG } from '../n8n-node.config';

describe('generate', () => {
	it('should generate the node properties from the committed spec and overrides', async () => {
		const { report, errors, files } = await generate(N8N_NODE_CONFIG);

		expect(report).toMatch(/^Operations: [1-9]\d*\./m);
		expect(errors).toEqual([]);
		expect(files.get(path.basename(N8N_NODE_CONFIG.outputFile))).toContain(
			'export const properties: INodeProperties[] = ',
		);
	}, 60_000);

	it('should omit custom fields from workflow node options and pagination', async () => {
		const { errors, files } = await generate(N8N_NODE_CONFIG);
		const workflow = files.get('workflow.generated.ts');

		expect(errors).toEqual([]);
		expect(workflow).toContain('value: "createWorkflow"');
		expect(workflow).toContain('value: "updateWorkflow"');
		expect(workflow).toContain('value: "getWorkflows"');
		expect(workflow).not.toContain('customFields');
	}, 60_000);

	it('should match the committed generated files', async () => {
		const { properties, files } = await generate(N8N_NODE_CONFIG);

		const outOfDate = await findOutOfDate(N8N_NODE_CONFIG.outputFile, files, properties);

		expect(outOfDate.join('\n')).toBe('');
	}, 60_000);

	it('should load the same properties from the committed files as it generates', async () => {
		const { properties } = await generate(N8N_NODE_CONFIG);

		expect(await loadProperties(N8N_NODE_CONFIG.outputFile)).toEqual(properties);
	}, 60_000);
});
