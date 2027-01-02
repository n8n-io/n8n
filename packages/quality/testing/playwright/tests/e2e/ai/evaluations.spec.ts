import { expect, test } from '../../../fixtures/base';

test.use({ capability: 'proxy' });

test.describe(
	'Evaluations',
	{
		annotation: [{ type: 'owner', description: 'AI Trust' }],
	},
	() => {
		test('should write the incremented value to each dataset row', async ({
			n8n,
			api,
			services,
		}) => {
			await services.proxy.clearAllExpectations();
			await services.proxy.loadExpectations('evaluations');
			await services.proxy.failOnUnmatched(['/token', '/v4/spreadsheets.*']);

			const {
				createdCredential: { id, name },
			} = await api.credentials.createCredentialFromDefinition({
				name: 'Test Google Sheets',
				type: 'googleSheetsOAuth2Api',
				data: {
					clientId: 'test-client',
					clientSecret: 'test-secret',
					oauthTokenData: { access_token: 'test-access-token', token_type: 'Bearer' },
				},
			});

			const { workflowId } = await api.workflows.importWorkflowFromFile('evaluations_loop.json', {
				transform: (workflow) => {
					for (const node of workflow.nodes ?? []) {
						if (node.credentials?.googleSheetsOAuth2Api) {
							node.credentials.googleSheetsOAuth2Api = { id, name };
						}
					}
					return workflow;
				},
			});
			await n8n.start.fromExistingWorkflow(workflowId);
			await n8n.canvas.clickExecuteWorkflowButton();

			await expect
				.poll(async () => {
					const executions = await api.workflows.getExecutions(workflowId);
					const requests = await services.proxy.getReceivedRequests('.*/values:batchUpdate');
					return {
						statuses: executions.map(({ status }) => status),
						writes: requests
							.filter(({ method }) => method === 'POST')
							.map(({ body }) => (body as { json: unknown })?.json),
					};
				})
				.toEqual({
					statuses: ['success', 'success'],
					writes: [
						{ data: [{ range: 'Sheet2!C2', values: [[11]] }], valueInputOption: 'RAW' },
						{ data: [{ range: 'Sheet2!C3', values: [[105]] }], valueInputOption: 'RAW' },
					],
				});
		});
	},
);
