import { findOutOfDate } from '../check';
import { generate } from '../generate';
import { N8N_NODE_CONFIG } from '../n8n-node.config';

describe('generate', () => {
	it('should generate the node properties from the committed spec and overrides', async () => {
		const { report, errors, content } = await generate(N8N_NODE_CONFIG);

		expect(report).toMatch(/^Operations: [1-9]\d*\./m);
		expect(errors).toEqual([]);
		expect(content).toContain('export const properties: INodeProperties[] = ');
	}, 60_000);

	it('should match the committed properties.generated.ts', async () => {
		const { properties, content } = await generate(N8N_NODE_CONFIG);

		const outOfDate = await findOutOfDate(N8N_NODE_CONFIG.outputFile, content, properties);

		expect(outOfDate.join('\n')).toBe('');
	}, 60_000);
});
