import type { LicenseState } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitProjectHooks } from '../execution-limit-project-hooks';

describe('ExecutionLimitProjectHooks', () => {
	const licenseState = mock<LicenseState>();
	const assignmentService = mock<ExecutionLimitAssignmentService>();
	const hooks = new ExecutionLimitProjectHooks(licenseState, assignmentService);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('removes the policy of a deleted project also when unlicensed', async () => {
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const announce = async () => {};
		assignmentService.removePolicyOfDeletedProject.mockResolvedValue(announce);
		const ctx = {};

		const result = await hooks.beforeProjectDeleted(
			{ projectId: 'project-1', userId: 'user-1', loginId: 'login-1' },
			ctx,
		);

		expect(assignmentService.removePolicyOfDeletedProject).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			'user-1',
			'login-1',
			ctx,
		);
		expect(result).toBe(announce);
	});

	it.each([
		[false, 0],
		[true, 1],
	])(
		'when licensed at the call is %s, assigns the newProjects policy %i times',
		async (licensed, calls) => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(licensed);

			await hooks.afterTeamProjectCreated('project-1');

			expect(assignmentService.assignPolicyToNewProject).toHaveBeenCalledTimes(calls);
			if (calls)
				expect(assignmentService.assignPolicyToNewProject).toHaveBeenCalledWith('project-1');
		},
	);
});
