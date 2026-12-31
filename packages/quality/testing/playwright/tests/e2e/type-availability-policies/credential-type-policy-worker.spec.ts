import {
	POLICY_PROPAGATION,
	POSTGRES_CREDENTIAL,
	postgresCredential,
	prepareTypePolicyInstance,
	typePolicyTestConfig,
	webhookRunOutcome,
	webhookToPostgresWorkflow,
} from './policy-helpers';
import { expect, test } from '../../../fixtures/base';
import { policyRule as rule } from '../../../services/type-policy-api-helper';

test.use(typePolicyTestConfig);

test.describe(
	'Credential type policies on a worker @mode:queue @licensed',
	{ annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }] },
	() => {
		test('should fail a production run on the worker when its credential type is blocked', async ({
			api,
		}) => {
			await prepareTypePolicyInstance(api);

			const { id: projectId } = await api.projects.createProject();
			const created = await api.credentials.createCredential(postgresCredential(projectId));
			const { workflowId, webhookPath, createdWorkflow } =
				await api.workflows.createWorkflowFromDefinition(
					webhookToPostgresWorkflow({ id: created.id, name: created.name }),
					{ projectId },
				);

			// Published before the block: a publish after it is refused on main.
			await api.workflows.activate(workflowId, createdWorkflow.versionId!);
			await api.credentialTypePolicies.setInstancePolicy({
				rules: [rule('deny', POSTGRES_CREDENTIAL)],
				defaultAction: 'allow',
			});

			await expect
				.poll(
					async () => await webhookRunOutcome(api, workflowId, `/webhook/${webhookPath}`),
					POLICY_PROPAGATION,
				)
				.toEqual({
					status: 'error',
					violations: [
						expect.objectContaining({
							kind: 'credential-type-unavailable',
							subject: POSTGRES_CREDENTIAL,
							scope: 'instance',
						}),
					],
				});
		});
	},
);
