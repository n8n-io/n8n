import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import type { CredentialsEntity } from '@n8n/db';
import { CredentialDataError, type Credentials } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import type { RestrictedWorkflowRepository } from '../database/repositories/restricted-workflow.repository';
import type {
	ComposedTypeVerdict,
	TypeAvailabilityPolicyService,
} from '../type-availability-policy.service';
import { WontExecuteWorkflowsProvider } from '../wont-execute-workflows.provider';

const SLACK = 'n8n-nodes-base.slack';
const SET = 'n8n-nodes-base.set';
const CODE = 'n8n-nodes-base.code';
const IN_USE = [SLACK, SET, CODE];
const CREDENTIAL_TYPES = ['slackApi', 'githubApi'];

const QUERY = { query: 'SELECT 1', parameters: {} };
const CREDENTIAL_QUERY = { query: 'SELECT 2', parameters: { credentialParameter: 'x' } };
const MISSING_QUERY = { query: 'SELECT 3', parameters: { missingParameter: 'y' } };
const NEEDS_SETUP_QUERY = { query: 'SELECT 4', parameters: { setupParameter: 'z' } };

const credential = (id: string) => mock<CredentialsEntity>({ id });

const verdicts = (denied: string[], inUse = IN_USE): ComposedTypeVerdict[] =>
	inUse.map((name) => ({
		name,
		action: denied.includes(name) ? 'deny' : 'allow',
		scope: 'instance',
		matchedRuleId: null,
		optInAvailable: false,
	}));

describe('WontExecuteWorkflowsProvider', () => {
	const service = mock<TypeAvailabilityPolicyService>();
	const licenseState = mock<LicenseState>();
	const restrictedWorkflowRepository = mock<RestrictedWorkflowRepository>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const credentialsService = mock<CredentialsService>();
	const provider = new WontExecuteWorkflowsProvider(
		service,
		licenseState,
		restrictedWorkflowRepository,
		policyEnforcementService,
		credentialsService,
	);

	/** The query of the workflows that match any of the causes. */
	const anyCauseQuery = async (causes: WorkflowExecutionBlockCause[]) =>
		(await provider.findExecutionBlockedWorkflowIds(causes)).anyCause;

	beforeEach(() => {
		vi.resetAllMocks();
		licenseState.isLicensed.mockReturnValue(true);
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
		restrictedWorkflowRepository.findRunningNodeTypes.mockResolvedValue(IN_USE);
		restrictedWorkflowRepository.restrictedNodeWorkflowIdsQuery.mockReturnValue(QUERY);
		restrictedWorkflowRepository.findRunningCredentialTypes.mockResolvedValue(CREDENTIAL_TYPES);
		restrictedWorkflowRepository.restrictedCredentialWorkflowIdsQuery.mockReturnValue(
			CREDENTIAL_QUERY,
		);
		restrictedWorkflowRepository.missingCredentialWorkflowIdsQuery.mockReturnValue(MISSING_QUERY);
		restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery.mockReturnValue(
			NEEDS_SETUP_QUERY,
		);
		service.evaluateComposedTypesForAllProjects.mockResolvedValue({
			withoutProjectPolicy: verdicts([CODE]),
			byProject: [],
		});
	});

	it('names only the projects whose policy changes the shared outcome, grouped by outcome', async () => {
		service.evaluateComposedTypesForAllProjects.mockResolvedValue({
			withoutProjectPolicy: verdicts([CODE]),
			byProject: [
				{ projectId: 'same-as-shared', verdicts: verdicts([CODE]) },
				{ projectId: 'denies-set-1', verdicts: verdicts([CODE, SET]) },
				{ projectId: 'denies-set-2', verdicts: verdicts([SET, CODE]) },
				{ projectId: 'denies-nothing', verdicts: verdicts([]) },
			],
		});

		await expect(anyCauseQuery(['restrictedNode'])).resolves.toBe(QUERY);

		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledWith('node-types', IN_USE);
		expect(restrictedWorkflowRepository.findRunningNodeTypes).toHaveBeenCalledWith({});
		expect(restrictedWorkflowRepository.restrictedNodeWorkflowIdsQuery).toHaveBeenCalledWith(
			{
				shared: [CODE],
				byProjects: [
					{ projectIds: ['denies-set-1', 'denies-set-2'], types: [SET, CODE] },
					{ projectIds: ['denies-nothing'], types: [] },
				],
				typesInUse: IN_USE,
			},
			{},
		);
	});

	it('reports nothing when the license has lapsed, as enforcement stops too', async () => {
		licenseState.isLicensed.mockReturnValue(false);

		await expect(anyCauseQuery(['restrictedNode'])).resolves.toBeNull();
		expect(restrictedWorkflowRepository.findRunningNodeTypes).not.toHaveBeenCalled();
	});

	it('reports nothing when no policy check runs at workflow start', async () => {
		policyEnforcementService.hasChecksFor.mockReturnValue(false);

		await expect(anyCauseQuery(['restrictedNode'])).resolves.toBeNull();
		expect(policyEnforcementService.hasChecksFor).toHaveBeenCalledWith('workflowStart');
		expect(restrictedWorkflowRepository.findRunningNodeTypes).not.toHaveBeenCalled();
	});

	it('reports nothing when no policy denies a node type in use', async () => {
		service.evaluateComposedTypesForAllProjects.mockResolvedValue({
			withoutProjectPolicy: verdicts([]),
			byProject: [{ projectId: 'denies-nothing', verdicts: verdicts([]) }],
		});

		await expect(anyCauseQuery(['restrictedNode'])).resolves.toBeNull();
		expect(restrictedWorkflowRepository.restrictedNodeWorkflowIdsQuery).not.toHaveBeenCalled();
	});

	it('shares one evaluation between concurrent requests', async () => {
		await Promise.all([
			provider.findExecutionBlockedWorkflowIds(['restrictedNode']),
			provider.findExecutionBlockedWorkflowIds(['restrictedNode']),
		]);
		await provider.findExecutionBlockedWorkflowIds(['restrictedNode']);

		expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledTimes(2);
	});

	describe('restricted credential', () => {
		it('judges the credential types in use against the credential policies of every project', async () => {
			service.evaluateComposedTypesForAllProjects.mockResolvedValue({
				withoutProjectPolicy: verdicts(['githubApi'], CREDENTIAL_TYPES),
				byProject: [
					{ projectId: 'denies-slack', verdicts: verdicts(['slackApi'], CREDENTIAL_TYPES) },
				],
			});

			await expect(anyCauseQuery(['restrictedCredential'])).resolves.toBe(CREDENTIAL_QUERY);

			expect(service.evaluateComposedTypesForAllProjects).toHaveBeenCalledWith(
				'credential-types',
				CREDENTIAL_TYPES,
			);
			expect(
				restrictedWorkflowRepository.restrictedCredentialWorkflowIdsQuery,
			).toHaveBeenCalledWith(
				{
					shared: ['githubApi'],
					byProjects: [{ projectIds: ['denies-slack'], types: ['slackApi'] }],
					typesInUse: CREDENTIAL_TYPES,
				},
				{},
			);
			expect(restrictedWorkflowRepository.findRunningNodeTypes).not.toHaveBeenCalled();
		});

		it('reports nothing when the license has lapsed, as enforcement stops too', async () => {
			licenseState.isLicensed.mockReturnValue(false);

			await expect(anyCauseQuery(['restrictedCredential'])).resolves.toBeNull();
			expect(restrictedWorkflowRepository.findRunningCredentialTypes).not.toHaveBeenCalled();
		});

		it('reports nothing when no credential of a known type is in use', async () => {
			restrictedWorkflowRepository.findRunningCredentialTypes.mockResolvedValue([]);

			await expect(anyCauseQuery(['restrictedCredential'])).resolves.toBeNull();
			expect(service.evaluateComposedTypesForAllProjects).not.toHaveBeenCalled();
		});
	});

	describe('missing credential', () => {
		it('returns its query without a policy evaluation', async () => {
			await expect(anyCauseQuery(['missingCredential'])).resolves.toBe(MISSING_QUERY);
			expect(service.evaluateComposedTypesForAllProjects).not.toHaveBeenCalled();
		});

		it('still returns its query when the license has lapsed', async () => {
			licenseState.isLicensed.mockReturnValue(false);
			policyEnforcementService.hasChecksFor.mockReturnValue(false);

			await expect(anyCauseQuery(['missingCredential'])).resolves.toBe(MISSING_QUERY);
		});
	});

	describe('credential needs setup', () => {
		const needsSetupQuery = async () => await anyCauseQuery(['credentialNeedsSetup']);

		it('selects the workflows of the credentials that have no data', async () => {
			const empty = credential('empty');
			const filled = credential('filled');
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([empty, filled]);
			credentialsService.decryptOrFail.mockImplementation(async (c) =>
				c === empty ? { apiKey: '' } : { apiKey: 'secret' },
			);

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
			expect(
				restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery,
			).toHaveBeenCalledWith(['empty'], {});
		});

		it('checks the data again on each request, so a credential that gets data leaves', async () => {
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([credential('first')]);
			credentialsService.decryptOrFail
				.mockResolvedValueOnce({ apiKey: '' })
				.mockResolvedValueOnce({ apiKey: 'secret' });

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
			await expect(needsSetupQuery()).resolves.toBeNull();
		});

		it('matches nothing when every credential has data', async () => {
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([credential('filled')]);
			credentialsService.decryptOrFail.mockResolvedValue({ apiKey: 'secret' });

			await expect(needsSetupQuery()).resolves.toBeNull();
			expect(
				restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery,
			).not.toHaveBeenCalled();
		});

		it('still selects the workflows when the license has lapsed', async () => {
			licenseState.isLicensed.mockReturnValue(false);
			policyEnforcementService.hasChecksFor.mockReturnValue(false);
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([credential('empty')]);
			credentialsService.decryptOrFail.mockResolvedValue({});

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
		});

		it('counts unreadable data as empty, as the credentials list shows it', async () => {
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([
				credential('unreadable'),
			]);
			credentialsService.decryptOrFail.mockRejectedValue(
				new CredentialDataError(mock<Credentials>(), 'Credentials could not be decrypted'),
			);

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
			expect(
				restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery,
			).toHaveBeenCalledWith(['unreadable'], {});
		});

		it('counts data that is not an object as empty, instead of failing the list', async () => {
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([
				credential('malformed'),
			]);
			// @ts-expect-error stored JSON can decrypt to a value that is not an object
			credentialsService.decryptOrFail.mockResolvedValue(null);

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
		});

		it('lets other work run during a long check, with the same result', async () => {
			const credentials = Array.from({ length: 100 }, (_, i) => credential(`c${i}`));
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue(credentials);
			let decrypted = 0;
			credentialsService.decryptOrFail.mockImplementation(async (c) => {
				// Hold the thread like a slow decrypt, so the check runs past one yield interval.
				const until = performance.now() + 1;
				while (performance.now() < until);
				decrypted++;
				return { apiKey: c.id === 'c99' ? '' : 'secret' };
			});
			let decryptedWhenOtherWorkRan: number | undefined;
			setImmediate(() => (decryptedWhenOtherWorkRan = decrypted));

			await expect(needsSetupQuery()).resolves.toBe(NEEDS_SETUP_QUERY);
			expect(decryptedWhenOtherWorkRan).toBeLessThan(100);
			expect(
				restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery,
			).toHaveBeenCalledWith(['c99'], {});
		});

		it('fails the request on an error other than unreadable data', async () => {
			restrictedWorkflowRepository.findRunningCredentials.mockResolvedValue([credential('broken')]);
			credentialsService.decryptOrFail.mockRejectedValue(new Error('connection lost'));

			await expect(needsSetupQuery()).rejects.toThrow('connection lost');
		});
	});

	describe('several causes', () => {
		it('joins the query of each cause, so a workflow that matches any of them is listed', async () => {
			await expect(
				anyCauseQuery(['restrictedNode', 'restrictedCredential', 'missingCredential']),
			).resolves.toEqual({
				query: 'SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3',
				parameters: { credentialParameter: 'x', missingParameter: 'y' },
			});
		});

		it('also returns the query of each cause, so the list can count each one', async () => {
			licenseState.isLicensed.mockReturnValue(false);

			const { byCause } = await provider.findExecutionBlockedWorkflowIds([
				'restrictedNode',
				'missingCredential',
			]);

			expect(byCause).toEqual({ restrictedNode: null, missingCredential: MISSING_QUERY });
		});

		it('leaves out a cause that matches nothing', async () => {
			licenseState.isLicensed.mockReturnValue(false);

			await expect(anyCauseQuery(['restrictedNode', 'missingCredential'])).resolves.toBe(
				MISSING_QUERY,
			);
		});

		it('reports nothing when no selected cause has a query', async () => {
			licenseState.isLicensed.mockReturnValue(false);

			await expect(anyCauseQuery(['restrictedNode', 'restrictedCredential'])).resolves.toBeNull();
		});
	});
});
