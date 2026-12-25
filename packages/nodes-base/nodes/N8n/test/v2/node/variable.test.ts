import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 variable operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should return success for a 204 response',
			{ resource: 'variable', operation: 'deleteVariable', variableId: 'variable1' },
			[{ method: 'delete', path: '/variables/variable1', statusCode: 204, responseBody: '' }],
			[{ success: true }],
		),
	);
});
