import { HIDDEN_FROM_SPEC } from '@n8n/api-types';

import { getGeneratedArtifacts } from '../generate';
import { removeHiddenFromSpec } from '../hidden-from-spec';

describe('removeHiddenFromSpec', () => {
	it('removes a hidden property and its required entry', () => {
		const schema = {
			type: 'object',
			properties: { id: { type: 'string' }, secret: { type: 'string', [HIDDEN_FROM_SPEC]: true } },
			required: ['id', 'secret'],
		};

		removeHiddenFromSpec(schema);

		expect(schema).toEqual({
			type: 'object',
			properties: { id: { type: 'string' } },
			required: ['id'],
		});
	});

	it('removes a parameter whose schema is hidden', () => {
		const operation = {
			parameters: [
				{ name: 'limit', in: 'query', schema: { type: 'number' } },
				{ name: 'secret', in: 'query', schema: { type: 'string', [HIDDEN_FROM_SPEC]: true } },
			],
		};

		removeHiddenFromSpec(operation);

		expect(operation).toEqual({
			parameters: [{ name: 'limit', in: 'query', schema: { type: 'number' } }],
		});
	});
});

describe('generated spec', () => {
	const artifacts = getGeneratedArtifacts();

	it('has no hidden marker, no owner field and no owner route', () => {
		for (const { outputPath, content } of artifacts) {
			expect({ outputPath, hidden: content.includes(HIDDEN_FROM_SPEC) }).toEqual({
				outputPath,
				hidden: false,
			});
			expect({ outputPath, owner: content.includes('ownerUserId') }).toEqual({
				outputPath,
				owner: false,
			});
		}
		expect(artifacts.map(({ outputPath }) => outputPath)).not.toContainEqual(
			expect.stringContaining('setWorkflowOwner'),
		);
	});
});
