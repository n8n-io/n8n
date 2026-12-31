import type { LicenseState } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import { NodeTypePolicyRestrictedTypesProvider } from '../restricted-node-types.provider';
import type {
	ComposedTypeVerdict,
	TypeAvailabilityPolicyService,
} from '../type-availability-policy.service';

const SLACK = 'n8n-nodes-base.slack';
const SET = 'n8n-nodes-base.set';
const CODE = 'n8n-nodes-base.code';
const IN_USE = [SLACK, SET, CODE];

const verdicts = (denied: string[]): ComposedTypeVerdict[] =>
	IN_USE.map((name) => ({
		name,
		action: denied.includes(name) ? 'deny' : 'allow',
		scope: 'instance',
		matchedRuleId: null,
		optInAvailable: false,
	}));

describe('NodeTypePolicyRestrictedTypesProvider', () => {
	const service = mock<TypeAvailabilityPolicyService>();
	const licenseState = mock<LicenseState>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const provider = new NodeTypePolicyRestrictedTypesProvider(
		service,
		licenseState,
		policyEnforcementService,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		licenseState.isLicensed.mockReturnValue(true);
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
	});

	it('reports only denied node types with the policy that blocks each one', async () => {
		service.evaluateComposedTypesFor.mockResolvedValue({
			versions: [],
			verdicts: [
				...verdicts([CODE]).filter(({ name }) => name !== SLACK),
				{
					name: SLACK,
					action: 'deny',
					scope: 'project',
					matchedRuleId: null,
					optInAvailable: false,
				},
			],
		});

		expect(await provider.getNodeTypeRestrictions('project-1', IN_USE)).toEqual(
			new Map([
				[CODE, 'Node type "n8n-nodes-base.code" is blocked by an instance policy'],
				[SLACK, 'Node type "n8n-nodes-base.slack" is blocked by a project policy'],
			]),
		);
	});
});
