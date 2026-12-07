import type { PolicyCleared } from '@n8n/decorators';

import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

/** A real admission token from a service with no checks, as an instance without the feature gets. */
export async function admissionFor(
	workflowId: string,
): Promise<PolicyCleared<'executionAdmission'>> {
	return await new PolicyEnforcementService().enforceExecutionAdmission(
		{
			artifact: { kind: 'workflow', id: workflowId, name: 'test' },
			projectId: null,
			projectType: null,
			mode: 'manual',
			source: null,
			engine: 'v1',
		},
		{ kind: 'system', reason: 'execution' },
	);
}
