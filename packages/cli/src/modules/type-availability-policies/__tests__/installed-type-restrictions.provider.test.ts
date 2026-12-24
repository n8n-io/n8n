import type { LicenseState } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND } from '../constants';
import {
	TypeAvailabilityPolicyInstalledTypeRestrictionsProvider,
	toRestrictedTypes,
} from '../installed-type-restrictions.provider';
import type {
	ComposedTypeVerdict,
	TypeAvailabilityPolicyService,
} from '../type-availability-policy.service';

const ALPHA = 'n8n-nodes-example.alpha';
const BETA = 'n8n-nodes-example.beta';
const GAMMA = 'n8n-nodes-example.gamma';
const PACKAGE_NODES = [ALPHA, BETA, GAMMA];

const verdicts = (
	denied: string[],
	{
		optInAvailable = false,
		names = PACKAGE_NODES,
		deniedBy = 'instance',
	}: {
		optInAvailable?: boolean;
		names?: readonly string[];
		deniedBy?: ComposedTypeVerdict['scope'];
	} = {},
): ComposedTypeVerdict[] =>
	names.map((name) => {
		const isDenied = denied.includes(name);
		return {
			name,
			action: isDenied ? 'deny' : 'allow',
			scope: isDenied ? deniedBy : 'instance',
			matchedRuleId: null,
			optInAvailable: isDenied && optInAvailable,
		};
	});

describe('toRestrictedTypes', () => {
	it('returns nothing when no scope denies a type', () => {
		expect(toRestrictedTypes(verdicts([]), [{ projectId: 'p1', verdicts: verdicts([]) }])).toEqual(
			[],
		);
	});

	it('reports a final instance deny as blocked on the instance', () => {
		expect(toRestrictedTypes(verdicts([ALPHA]), [])).toEqual([
			{ type: ALPHA, blockedOn: 'instance', optInAvailable: false },
		]);
	});

	it('reports an unsatisfied delegation as blocked on the instance with opt-in available', () => {
		expect(toRestrictedTypes(verdicts([ALPHA], { optInAvailable: true }), [])).toEqual([
			{ type: ALPHA, blockedOn: 'instance', optInAvailable: true },
		]);
	});

	it('keeps a delegated type on the instance even when a project opts in', () => {
		expect(
			toRestrictedTypes(verdicts([ALPHA], { optInAvailable: true }), [
				{ projectId: 'opts-in', verdicts: verdicts([]) },
			]),
		).toEqual([{ type: ALPHA, blockedOn: 'instance', optInAvailable: true }]);
	});

	it('reports a type the instance allows but some projects deny', () => {
		expect(
			toRestrictedTypes(verdicts([]), [
				{ projectId: 'p1', verdicts: verdicts([BETA], { deniedBy: 'project' }) },
				{ projectId: 'p2', verdicts: verdicts([BETA, GAMMA], { deniedBy: 'project' }) },
				{ projectId: 'p3', verdicts: verdicts([]) },
			]),
		).toEqual([
			{ type: BETA, blockedOn: 'projects', optInAvailable: false },
			{ type: GAMMA, blockedOn: 'projects', optInAvailable: false },
		]);
	});

	it('reports instance and project blocks side by side', () => {
		expect(
			toRestrictedTypes(verdicts([ALPHA]), [
				{
					projectId: 'p1',
					verdicts: [
						...verdicts([ALPHA], { names: [ALPHA] }),
						...verdicts([BETA], { names: [BETA, GAMMA], deniedBy: 'project' }),
					],
				},
			]),
		).toEqual([
			{ type: ALPHA, blockedOn: 'instance', optInAvailable: false },
			{ type: BETA, blockedOn: 'projects', optInAvailable: false },
		]);
	});
});

describe('TypeAvailabilityPolicyInstalledTypeRestrictionsProvider', () => {
	const EXAMPLE_API = 'exampleApi';
	const OTHER_API = 'otherApi';
	const PACKAGE_CREDENTIALS = [EXAMPLE_API, OTHER_API];

	const service = mock<TypeAvailabilityPolicyService>();
	const licenseState = mock<LicenseState>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const provider = new TypeAvailabilityPolicyInstalledTypeRestrictionsProvider(
		service,
		licenseState,
		policyEnforcementService,
	);

	const FULL_INPUT = { nodeTypes: PACKAGE_NODES, credentialTypes: PACKAGE_CREDENTIALS };

	const deniedOnInstance = (names: readonly string[], denied: string[]) => ({
		withoutProjectPolicy: verdicts(denied, { names }),
		byProject: [],
	});

	beforeEach(() => {
		vi.resetAllMocks();
		licenseState.isLicensed.mockReturnValue(true);
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
		service.evaluateComposedTypesForAllProjects.mockImplementation(async (kind, names) =>
			kind === NODE_TYPES_KIND
				? deniedOnInstance(names, [ALPHA])
				: deniedOnInstance(names, [EXAMPLE_API]),
		);
	});

	it('evaluates the package node types and credential types against their policies', async () => {
		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toEqual({
			nodeTypes: [{ type: ALPHA, blockedOn: 'instance', optInAvailable: false }],
			credentialTypes: [{ type: EXAMPLE_API, blockedOn: 'instance', optInAvailable: false }],
		});
		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledWith(
			NODE_TYPES_KIND,
			PACKAGE_NODES,
		);
		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledWith(
			CREDENTIAL_TYPES_KIND,
			PACKAGE_CREDENTIALS,
		);
	});

	it('reports a credential type that some projects block', async () => {
		service.evaluateComposedTypesForAllProjects.mockImplementation(async (kind, names) =>
			kind === NODE_TYPES_KIND
				? deniedOnInstance(names, [])
				: {
						...deniedOnInstance(names, []),
						byProject: [
							{
								projectId: 'p1',
								verdicts: verdicts([OTHER_API], { names, deniedBy: 'project' }),
							},
						],
					},
		);

		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toEqual({
			nodeTypes: [],
			credentialTypes: [{ type: OTHER_API, blockedOn: 'projects', optInAvailable: false }],
		});
	});

	it('returns empty lists when the policies block nothing', async () => {
		service.evaluateComposedTypesForAllProjects.mockImplementation(async (_kind, names) =>
			deniedOnInstance(names, []),
		);

		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toEqual({
			nodeTypes: [],
			credentialTypes: [],
		});
	});

	it('returns null when the instance is not licensed for type policies', async () => {
		licenseState.isLicensed.mockReturnValue(false);

		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toBeNull();
		expect(licenseState.isLicensed).toHaveBeenCalledWith(
			LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES,
		);
		expect(service.evaluateComposedTypesForAllProjects).not.toHaveBeenCalled();
	});

	it('evaluates when only the save point has policy checks', async () => {
		policyEnforcementService.hasChecksFor.mockImplementation((point) => point === 'workflowSave');

		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toEqual({
			nodeTypes: [{ type: ALPHA, blockedOn: 'instance', optInAvailable: false }],
			credentialTypes: [{ type: EXAMPLE_API, blockedOn: 'instance', optInAvailable: false }],
		});
	});

	it('returns null when neither the start nor the save point has policy checks', async () => {
		policyEnforcementService.hasChecksFor.mockReturnValue(false);

		await expect(provider.describeRestrictions(FULL_INPUT)).resolves.toBeNull();
		expect(service.evaluateComposedTypesForAllProjects).not.toHaveBeenCalled();
	});

	it('skips the evaluation of a kind with no types in the package', async () => {
		await expect(
			provider.describeRestrictions({ nodeTypes: PACKAGE_NODES, credentialTypes: [] }),
		).resolves.toEqual({
			nodeTypes: [{ type: ALPHA, blockedOn: 'instance', optInAvailable: false }],
			credentialTypes: [],
		});
		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledTimes(1);
		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledWith(
			NODE_TYPES_KIND,
			PACKAGE_NODES,
		);
	});

	it('evaluates the credential types when the input has no node types', async () => {
		await expect(
			provider.describeRestrictions({ nodeTypes: [], credentialTypes: PACKAGE_CREDENTIALS }),
		).resolves.toEqual({
			nodeTypes: [],
			credentialTypes: [{ type: EXAMPLE_API, blockedOn: 'instance', optInAvailable: false }],
		});
		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledTimes(1);
	});
});
