import type { LicenseState } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import { NodeTypePolicyRestrictedTypesProvider } from '../restricted-node-types.provider';
import { SaveTypeRestrictions } from '../save-type-restrictions';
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
		new SaveTypeRestrictions(service, licenseState, policyEnforcementService),
	);

	beforeEach(() => {
		vi.resetAllMocks();
		licenseState.isLicensed.mockReturnValue(true);
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
	});

	it('reports each denied node type as the violation the save check would report', async () => {
		service.evaluateComposedTypesFor.mockResolvedValue({
			versions: [],
			verdicts: [
				...verdicts([CODE]).filter(({ name }) => name !== SLACK),
				{
					name: SLACK,
					action: 'deny',
					scope: 'project',
					matchedRuleId: 'rule-1',
					optInAvailable: true,
				},
			],
		});

		expect(await provider.getNodeTypeRestrictions('project-1', IN_USE)).toEqual(
			new Map([
				[
					CODE,
					{
						kind: 'node-type-unavailable',
						checkId: 'node-type-availability',
						message: 'Node type "n8n-nodes-base.code" is blocked by an instance policy',
						subject: CODE,
						subjectType: 'nodeType',
						scope: 'instance',
						projectId: 'project-1',
						optInAvailable: false,
					},
				],
				[
					SLACK,
					{
						kind: 'node-type-unavailable',
						checkId: 'node-type-availability',
						message: 'Node type "n8n-nodes-base.slack" is blocked by a project policy',
						subject: SLACK,
						subjectType: 'nodeType',
						scope: 'project',
						matchedRuleId: 'rule-1',
						projectId: 'project-1',
						optInAvailable: true,
					},
				],
			]),
		);
	});

	it('reports no project and no opt-in when the thread has no project', async () => {
		service.evaluateComposedTypesFor.mockResolvedValue({
			versions: [],
			verdicts: [{ ...verdicts([CODE])[2], optInAvailable: true }],
		});

		const restrictions = await provider.getNodeTypeRestrictions(null, IN_USE);

		expect(restrictions.get(CODE)).not.toHaveProperty('projectId');
		expect(restrictions.get(CODE)?.optInAvailable).toBe(false);
	});

	it('reports nothing without the license', async () => {
		licenseState.isLicensed.mockReturnValue(false);

		expect(await provider.getNodeTypeRestrictions('project-1', IN_USE)).toEqual(new Map());
		expect(service.evaluateComposedTypesFor).not.toHaveBeenCalled();
	});
});
