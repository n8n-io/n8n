/**
 * One command run per file: the policy module registers its implementation once per process,
 * so a second `init()` in the same file would throw.
 */
import {
	createTeamProject,
	createWorkflow,
	mockInstance,
	testModules,
} from '@n8n/backend-test-utils';
import { Logger } from '@n8n/backend-common';
import { LICENSE_FEATURES, type BooleanLicenseFeature } from '@n8n/constants';
import { SharedWorkflowRepository, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { Reset } from '@/commands/user-management/reset';
import { POLICY_BLOCKED_RESET_INSTRUCTION } from '@/constants';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NODE_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import { TypeAvailabilityPolicyService } from '@/modules/type-availability-policies/type-availability-policy.service';
import { NodeTypes } from '@/node-types';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { setupTestCommand } from '@test-integration/utils/test-command';

import { createMember, createOwner } from '../shared/db/users';

const BLOCKED = 'n8n-nodes-base.code';

beforeAll(async () => {
	await testModules.loadModules(['policy-infrastructure', 'type-availability-policies']);
});

mockInstance(LoadNodesAndCredentials, { loaders: {} });
mockInstance(NodeTypes, {
	resolveBaseName: (name: string) => ({ baseName: name, isSyntheticTool: false }),
});
mockInstance(License, {
	isLicensed: (feature: BooleanLicenseFeature) =>
		feature === LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES,
});
const command = setupTestCommand(Reset);

test('user-management:reset stops before any change when a workflow to move uses a blocked node', async () => {
	const owner = await createOwner();
	await Container.get(TypeAvailabilityPolicyService).setEffectivePolicy(
		NODE_TYPES_KIND,
		null,
		{
			rules: [{ id: 'deny-code', action: 'deny', selector: { kind: 'name', value: BLOCKED } }],
			defaultAction: 'allow',
		},
		0,
		owner.id,
	);
	const member = await createMember();
	// A team project, so a source set of personal projects only would not pass.
	const teamProject = await createTeamProject();
	const workflow = await createWorkflow(
		{
			nodes: [
				{
					id: 'code',
					name: 'Code',
					type: BLOCKED,
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
		},
		teamProject,
	);

	const error: unknown = await command.run().catch((e: unknown) => e);
	expect(error).toBeInstanceOf(PolicyViolationError);
	expect((error as PolicyViolationError).message).toContain(`"${BLOCKED}" is blocked`);

	// The harness skips `catch`, where the CLI prints the recovery instruction.
	const logError = vi.spyOn(Container.get(Logger), 'error');
	await new Reset().catch(error as PolicyViolationError);
	expect(logError).toHaveBeenCalledWith(POLICY_BLOCKED_RESET_INSTRUCTION);

	await expect(Container.get(UserRepository).findOneBy({ id: member.id })).resolves.not.toBeNull();
	await expect(
		Container.get(SharedWorkflowRepository).findBy({ workflowId: workflow.id }),
	).resolves.toMatchObject([{ projectId: teamProject.id, role: 'workflow:owner' }]);
});
