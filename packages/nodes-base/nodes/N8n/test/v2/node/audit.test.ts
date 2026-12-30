import { setupN8nV2Harness, testData } from './helpers';

const auditReport = { 'Credentials Risk Report': { risk: 'credentials', sections: [] } };

describe('N8nV2 audit operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the audit options in the additionalOptions object of the body',
			{
				resource: 'audit',
				operation: 'generateAudit',
				options: { categories: ['credentials', 'nodes'], daysAbandonedWorkflow: 30 },
			},
			[
				{
					method: 'post',
					path: '/audit',
					requestBody: {
						additionalOptions: { categories: ['credentials', 'nodes'], daysAbandonedWorkflow: 30 },
					},
					statusCode: 200,
					responseBody: auditReport,
				},
			],
			[auditReport],
		),
	);
});
