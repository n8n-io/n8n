import type { SerializedCredential } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import type { CredentialsFinderService, EventService } from '@n8n/backend-services';
import { GLOBAL_OWNER_ROLE } from '@n8n/db';
import type {
	CredentialsEntity,
	ICredentialsDb,
	OperationContext,
	Project,
	SharedCredentials,
	User,
} from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { ForbiddenError, NotFoundError, UnprocessableRequestError } from '@n8n/errors';
import { CredentialDataError, Credentials } from 'n8n-core';
import type { CredentialTypes } from '@/credential-types';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { EnterpriseCredentialsService } from '@/credentials/credentials.service.ee';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import { userHasScopes } from '@/permissions.ee/check-access';

import type { ImportContext } from '../../../n8n-packages.types';
import { CredentialImporter } from '../credential-importer';
import { CredentialMatcherFactory } from '../credential-matcher-factory';
import type {
	CredentialBindingRequest,
	CredentialImportPlan,
	CredentialResolutionFailure,
	CredentialUpdateCandidate,
} from '../credential.types';
import { IdBasedCredentialMatcher } from '../id-based-credential-matcher';
import { NameAndTypeCredentialMatcher } from '../name-and-type-credential-matcher';
import { TypeOnlyCredentialMatcher } from '../type-only-credential-matcher';

type UsableCredential = Awaited<
	ReturnType<CredentialsService['getCredentialsAUserCanUseInAWorkflow']>
>[number];
type CredentialRequirement = NonNullable<CredentialBindingRequest['requirements']>[number];

vi.mock('@/permissions.ee/check-access', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/permissions.ee/check-access')>()),
	userHasScopes: vi.fn(),
}));

const usable = (id: string, type = 'githubApi'): UsableCredential =>
	({ id, type }) as UsableCredential;

const unreadable = () =>
	new CredentialDataError(
		new Credentials({ id: 'cred-1', name: 'GitHub' }, 'githubApi'),
		'Credentials could not be decrypted.',
	);

describe('CredentialImporter', () => {
	const credentialsService = mock<CredentialsService>();
	const credentialsFinder = mock<CredentialsFinderService>();
	const eventService = mock<EventService>();
	const credentialsOverwrites = mock<CredentialsOverwrites>();
	const credentialTypes = mock<CredentialTypes>();
	const enterpriseCredentialsService = mock<EnterpriseCredentialsService>();
	const licenseState = mock<LicenseState>();
	const targetProject = mock<Project>({ id: 'project-target' });
	const user = mock<User>({ id: 'user-1', role: GLOBAL_OWNER_ROLE });

	let importer: CredentialImporter;

	const context: ImportContext = {
		user,
		projectId: targetProject.id,
		folderId: null,
		publicApi: false,
	};

	const bindingRequest = (
		requirements: CredentialBindingRequest['requirements'],
		options: {
			credentialBindings?: CredentialBindingRequest['credentialBindings'];
			missingMode?: CredentialBindingRequest['missingMode'];
			matchingMode?: CredentialBindingRequest['matchingMode'];
			conflictPolicy?: CredentialBindingRequest['conflictPolicy'];
			packageCredentials?: CredentialBindingRequest['packageCredentials'];
			updateScope?: CredentialBindingRequest['updateScope'];
			allowUnresolvedIds?: CredentialBindingRequest['allowUnresolvedIds'];
		} = {},
	): CredentialBindingRequest => ({
		requirements,
		matchingMode: options.matchingMode ?? 'id-only',
		missingMode: options.missingMode ?? 'must-preexist',
		credentialBindings: options.credentialBindings,
		conflictPolicy: options.conflictPolicy ?? 'keep-existing',
		packageCredentials: options.packageCredentials,
		updateScope: options.updateScope ?? { projectIds: new Set([targetProject.id]) },
		...(options.allowUnresolvedIds ? { allowUnresolvedIds: options.allowUnresolvedIds } : {}),
	});

	const emptyPlan = (): CredentialImportPlan => ({
		successes: new Map(),
		stubIds: new Map(),
		failures: [],
		candidates: [],
		updates: [],
		forbidden: [],
		selected: { missing: [], updates: [], unchanged: [] },
	});

	const packageCredential = (
		overrides: Partial<CredentialRequirement> & Pick<CredentialRequirement, 'id'>,
	): CredentialRequirement => ({
		name: 'Source GitHub',
		type: 'githubApi',
		usedBy: [{ kind: 'workflow', id: 'wf-1' }],
		...overrides,
	});

	const notFoundFailure = (
		credential: CredentialRequirement,
		overrides: Partial<CredentialResolutionFailure> = {},
	): CredentialResolutionFailure => ({
		kind: 'not_found',
		sourceId: credential.id,
		name: credential.name,
		type: credential.type,
		...overrides,
	});

	beforeEach(() => {
		vi.clearAllMocks();
		credentialTypes.recognizes.mockReturnValue(true);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
		credentialsService.findUsageScopes.mockResolvedValue(new Map());
		Container.set(
			IdBasedCredentialMatcher,
			new IdBasedCredentialMatcher(credentialTypes, credentialsService),
		);
		importer = new CredentialImporter(
			new CredentialMatcherFactory(
				Container.get(IdBasedCredentialMatcher),
				new NameAndTypeCredentialMatcher(credentialTypes, credentialsService),
				new TypeOnlyCredentialMatcher(credentialTypes, credentialsService),
			),
			credentialsService,
			credentialsFinder,
			eventService,
			credentialsOverwrites,
			credentialTypes,
			enterpriseCredentialsService,
			licenseState,
		);
	});

	it('returns matched bindings when credentials exist on the target instance', async () => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			usable('cred-manifest'),
		]);

		const request = bindingRequest([
			{
				id: 'cred-manifest',
				name: 'Manifest GitHub',
				type: 'githubApi',
				usedBy: [{ kind: 'workflow', id: 'wf-1' }],
			},
		]);
		const credentialResolution = await importer.plan(context, request);

		expect(credentialResolution.successes).toEqual(new Map([['cred-manifest', 'cred-manifest']]));
		expect(credentialResolution.failures).toEqual([]);
		expect(importer.blockingFailures(request, credentialResolution)).toEqual([]);
	});

	it('plan reports failures without throwing, and must-preexist treats them as blocking', async () => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

		const request = bindingRequest([
			{
				id: 'cred-missing',
				name: 'Missing',
				type: 'githubApi',
				usedBy: [
					{ kind: 'workflow', id: 'wf-1' },
					{ kind: 'agent', id: 'wf-1' },
				],
			},
		]);
		const credentialResolution = await importer.plan(context, request);

		expect(credentialResolution.successes).toEqual(new Map());
		expect(credentialResolution.failures).toEqual([
			{
				kind: 'not_found',
				reason: 'not-on-instance',
				sourceId: 'cred-missing',
				name: 'Missing',
				type: 'githubApi',
			},
		]);
		expect(importer.blockingFailures(request, credentialResolution)).toEqual([
			{
				kind: 'not_found',
				reason: 'not-on-instance',
				sourceId: 'cred-missing',
				name: 'Missing',
				type: 'githubApi',
			},
		]);
	});

	it('uses explicit bindings before id-only matching', async () => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			usable('target-cred'),
		]);

		const request = bindingRequest(
			[
				{
					id: 'source-cred',
					name: 'Source GitHub',
					type: 'githubApi',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			],
			{ credentialBindings: new Map([['source-cred', 'target-cred']]) },
		);
		const credentialResolution = await importer.plan(context, request);

		expect(credentialResolution.successes).toEqual(new Map([['source-cred', 'target-cred']]));
		expect(credentialResolution.failures).toEqual([]);
	});

	it('should error when the source of an explicit credential binding is not in the package', async () => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			usable('target-cred'),
		]);

		const request = bindingRequest([], {
			credentialBindings: new Map([['missing-source', 'target-cred']]),
		});
		const credentialResolution = await importer.plan(context, request);

		expect(credentialResolution.successes).toEqual(new Map());
		expect(credentialResolution.failures).toEqual([
			{
				kind: 'source_not_found',
				sourceId: 'missing-source',
				targetId: 'target-cred',
			},
		]);
	});

	it('should error when the target of an explicit credential binding is inaccessible', async () => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			usable('source-cred'),
		]);

		const request = bindingRequest(
			[
				{
					id: 'source-cred',
					name: 'Source GitHub',
					type: 'githubApi',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			],
			{ credentialBindings: new Map([['source-cred', 'target-missing']]) },
		);
		const credentialResolution = await importer.plan(context, request);

		expect(credentialResolution.successes).toEqual(new Map());
		expect(credentialResolution.failures).toEqual([
			{
				kind: 'not_found',
				reason: 'not-on-instance',
				sourceId: 'source-cred',
				name: 'Source GitHub',
				type: 'githubApi',
				targetId: 'target-missing',
			},
		]);
	});

	describe('credentials that can stay unresolved', () => {
		const allowed = packageCredential({ id: 'cred-allowed' });
		const other = packageCredential({ id: 'cred-other' });
		const allowUnresolvedIds = new Set([allowed.id]);
		const member = mock<User>({ id: 'user-2', role: { slug: 'global:member', scopes: [] } });

		it('raises no failure and creates nothing for an allowed id that this instance does not hold', async () => {
			const request = bindingRequest([allowed, other], { allowUnresolvedIds });

			const plan = await importer.plan(context, request);
			const result = await importer.apply(context, request, plan);

			// Another id still fails.
			const failure = notFoundFailure(other, { reason: 'not-on-instance' });
			expect(plan.failures).toEqual([failure]);
			expect(importer.blockingFailures(request, plan)).toEqual([failure]);
			expect(plan.stubIds.size).toBe(0);
			expect(result).toEqual({
				bindings: new Map(),
				matched: [],
				stubbed: [],
				seeded: [],
				incomplete: [],
			});
			expect(credentialsService.createStubCredential).not.toHaveBeenCalled();
		});

		it('plans a stub for the other missing credentials only, in a mode that creates credentials', async () => {
			const request = bindingRequest([allowed, other], {
				missingMode: 'create-stub',
				allowUnresolvedIds,
			});
			credentialsService.createStubCredential.mockResolvedValue({ id: other.id } as never);

			const plan = await importer.plan(context, request);
			const result = await importer.apply(context, request, plan);

			expect([...plan.stubIds.keys()]).toEqual([other.id]);
			expect(credentialsService.createStubCredential).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ id: other.id }),
				user,
			);
			expect(result.stubbed).toEqual([other.id]);
		});

		it('does not depend on what the user can read', async () => {
			const request = bindingRequest([allowed], { allowUnresolvedIds });

			const plan = await importer.plan({ ...context, user: member }, request);

			expect(plan.failures).toEqual([]);
			expect(credentialsService.findUsageScopes).toHaveBeenCalledExactlyOnceWith([allowed.id]);
		});

		it.each([
			['a user who can read all credentials', user, { reason: 'access-required' as const }],
			['a user who cannot', member, {}],
		])(
			'still fails for an allowed id of a credential that exists on this instance, for %s',
			async (_case, actor, reason) => {
				credentialsService.findUsageScopes.mockResolvedValue(new Map([[allowed.id, 'project']]));
				const request = bindingRequest([allowed], { allowUnresolvedIds });

				const plan = await importer.plan({ ...context, user: actor }, request);

				expect(importer.blockingFailures(request, plan)).toEqual([
					notFoundFailure(allowed, reason),
				]);
			},
		);

		it('still fails for an allowed id that an explicit binding sends to a credential the project cannot use', async () => {
			const request = bindingRequest([allowed], {
				allowUnresolvedIds,
				credentialBindings: new Map([[allowed.id, 'target-missing']]),
			});

			const plan = await importer.plan(context, request);

			expect(importer.blockingFailures(request, plan)).toEqual([
				notFoundFailure(allowed, { reason: 'not-on-instance', targetId: 'target-missing' }),
			]);
		});

		it('still fails for an allowed id of a credential type that this instance does not know', async () => {
			credentialTypes.recognizes.mockReturnValue(false);
			const request = bindingRequest([allowed], { allowUnresolvedIds });

			const plan = await importer.plan(context, request);

			expect(importer.blockingFailures(request, plan)).toEqual([
				expect.objectContaining({ kind: 'unknown_type', sourceId: allowed.id }),
			]);
		});

		it.each([[undefined], [new Set<string>()]])(
			'fails for every missing credential when the option is %o, and reads nothing more',
			async (ids) => {
				const request = bindingRequest([allowed, other], { allowUnresolvedIds: ids });

				const plan = await importer.plan({ ...context, user: member }, request);

				expect(importer.blockingFailures(request, plan)).toEqual([
					notFoundFailure(allowed),
					notFoundFailure(other),
				]);
				expect(credentialsService.findUsageScopes).not.toHaveBeenCalled();
			},
		);
	});

	describe('create-stub', () => {
		it('blocks an unresolved untyped Agent credential instead of planning a stub', async () => {
			const request = bindingRequest(
				[{ id: 'unknown', usedBy: [{ kind: 'agent', id: 'agent' }] }],
				{ missingMode: 'create-stub' },
			);
			const plan = await importer.plan(context, request);
			expect(plan.stubIds.size).toBe(0);
			expect(importer.blockingFailures(request, plan)).toEqual([
				expect.objectContaining({ sourceId: 'unknown', kind: 'not_found' }),
			]);
		});
		it('apply creates one stub per missing source id and dedupes shared references', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'stub-1' } as never);

			const missingCredential = packageCredential({
				id: 'missing-cred',
				name: 'Missing GitHub',
				usedBy: [
					{ kind: 'workflow', id: 'wf-1' },
					{ kind: 'workflow', id: 'wf-2' },
				],
			});
			const request = bindingRequest([missingCredential], { missingMode: 'create-stub' });
			const resolution = await importer.plan(context, request);

			const result = await importer.apply(context, request, resolution);

			expect(credentialsService.createStubCredential).toHaveBeenCalledTimes(1);
			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: 'missing-cred',
					name: 'Missing GitHub',
					type: 'githubApi',
					projectId: 'project-target',
				},
				user,
			);
			expect(result).toEqual({
				bindings: new Map([['missing-cred', 'stub-1']]),
				matched: [],
				stubbed: ['missing-cred'],
				seeded: [],
				incomplete: [],
			});
		});

		it('apply does not stub not_found failures with an explicit binding target', async () => {
			const sourceCredential = packageCredential({ id: 'source-cred' });
			const request = bindingRequest([sourceCredential], {
				missingMode: 'create-stub',
				credentialBindings: new Map([['source-cred', 'target-missing']]),
			});

			const result = await importer.apply(context, request, {
				...emptyPlan(),
				stubIds: new Map(),
				failures: [notFoundFailure(sourceCredential, { targetId: 'target-missing' })],
			});

			expect(credentialsService.createStubCredential).not.toHaveBeenCalled();
			expect(result).toEqual({
				bindings: new Map(),
				matched: [],
				stubbed: [],
				seeded: [],
				incomplete: [],
			});
		});

		it('apply stubs not_found failures from failure metadata without requirements', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'stub-1' } as never);

			const result = await importer.apply(
				context,
				bindingRequest([], { missingMode: 'create-stub' }),
				{
					...emptyPlan(),
					stubIds: new Map([['orphan-not-in-requirements', 'orphan-not-in-requirements']]),
					failures: [
						notFoundFailure(
							packageCredential({
								id: 'orphan-not-in-requirements',
								name: 'Package GitHub',
							}),
						),
					],
				},
			);

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: 'orphan-not-in-requirements',
					name: 'Package GitHub',
					type: 'githubApi',
					projectId: 'project-target',
				},
				user,
			);
			expect(result.stubbed).toEqual(['orphan-not-in-requirements']);
		});

		it('apply uses the fresh ID reserved during name-and-type planning', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'stub-1' } as never);

			const missingCredential = packageCredential({ id: 'missing-cred', name: 'Missing GitHub' });
			const request = bindingRequest([missingCredential], {
				missingMode: 'create-stub',
				matchingMode: 'name-and-type',
			});

			const plan = await importer.plan(context, request);
			const targetId = plan.stubIds.get('missing-cred');
			expect(targetId).toBeDefined();
			expect(targetId).not.toBe('missing-cred');
			await importer.apply(context, request, plan);

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: targetId,
					name: 'Missing GitHub',
					type: 'githubApi',
					projectId: 'project-target',
				},
				user,
			);
		});

		it('reuses the source id so a repeated pull resolves the stub instead of restubbing', async () => {
			const missingCredential = packageCredential({ id: 'cred-source', name: 'Source GitHub' });

			credentialsService.createStubCredential.mockResolvedValue({ id: 'cred-source' } as never);
			const firstRequest = bindingRequest([missingCredential], { missingMode: 'create-stub' });
			const firstResult = await importer.apply(context, firstRequest, {
				...emptyPlan(),
				stubIds: new Map([[missingCredential.id, missingCredential.id]]),
				failures: [notFoundFailure(missingCredential)],
			});

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'cred-source' }),
				user,
			);
			expect(firstResult.bindings).toEqual(new Map([['cred-source', 'cred-source']]));

			vi.clearAllMocks();
			credentialTypes.recognizes.mockReturnValue(true);
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				usable('cred-source'),
			]);

			const resolution = await importer.plan(context, firstRequest);
			const secondResult = await importer.apply(context, firstRequest, resolution);

			expect(credentialsService.createStubCredential).not.toHaveBeenCalled();
			expect(secondResult).toEqual({
				bindings: new Map([['cred-source', 'cred-source']]),
				matched: ['cred-source'],
				stubbed: [],
				seeded: [],
				incomplete: [],
			});
		});

		it('apply rejects when stub creation lacks credential:create', async () => {
			credentialsService.createStubCredential.mockRejectedValue(
				new ForbiddenError(
					"You don't have the permissions to save the credential in this project.",
				),
			);

			const missingCredential = packageCredential({
				id: 'missing-cred',
				name: 'Missing',
			});
			await expect(
				importer.apply(
					context,
					bindingRequest([missingCredential], { missingMode: 'create-stub' }),
					{
						...emptyPlan(),
						stubIds: new Map([[missingCredential.id, missingCredential.id]]),
						failures: [notFoundFailure(missingCredential)],
					},
				),
			).rejects.toBeInstanceOf(ForbiddenError);
		});
	});
	describe('missing credential that several project scopes use', () => {
		const missing = packageCredential({ id: 'missing-cred', name: 'Missing GitHub' });
		const sharedPlan = (): CredentialImportPlan => ({
			...emptyPlan(),
			stubIds: new Map([['missing-cred', 'missing-cred']]),
			failures: [notFoundFailure(missing)],
			sharedStubIds: new Set(['missing-cred']),
		});

		it('blocks under id-only when another credential on the instance has the source id', async () => {
			const member = mock<User>({ id: 'member-1', role: { slug: 'global:member', scopes: [] } });
			credentialsService.findUsageScopes.mockResolvedValue(new Map([['missing-cred', 'project']]));
			const request = bindingRequest([missing], { missingMode: 'create-stub' });

			const plan = await importer.plan({ ...context, user: member }, request);

			expect(plan.stubIds.size).toBe(0);
			expect(importer.blockingFailures(request, plan)).toEqual([
				expect.objectContaining({ sourceId: 'missing-cred', existsOnInstance: true }),
			]);
		});

		it('does not mark failures under name-and-type', async () => {
			credentialsService.findUsageScopes.mockResolvedValue(new Map([['missing-cred', 'project']]));
			const request = bindingRequest([missing], {
				missingMode: 'create-stub',
				matchingMode: 'name-and-type',
			});

			const plan = await importer.plan(context, request);

			expect(plan.failures).toEqual([expect.not.objectContaining({ existsOnInstance: true })]);
		});

		it('apply shares the credential instead of creating it, and emits the share event', async () => {
			enterpriseCredentialsService.shareWithProjects.mockResolvedValue([mock<SharedCredentials>()]);
			const request = bindingRequest([missing], { missingMode: 'create-stub' });

			const result = await importer.apply(context, request, sharedPlan());

			expect(credentialsService.createStubCredential).not.toHaveBeenCalled();
			expect(enterpriseCredentialsService.shareWithProjects).toHaveBeenCalledWith(
				user,
				'missing-cred',
				['project-target'],
			);
			expect(eventService.emit).toHaveBeenCalledWith('credentials-shared', {
				user,
				credentialType: 'githubApi',
				credentialId: 'missing-cred',
				userIdSharer: 'user-1',
				userIdsShareesAdded: ['project-target'],
				shareesRemoved: null,
			});
			expect(result.bindings).toEqual(new Map([['missing-cred', 'missing-cred']]));
			expect(result.stubbed).toEqual(['missing-cred']);
		});

		it('apply throws when the share writes no row', async () => {
			enterpriseCredentialsService.shareWithProjects.mockResolvedValue([]);
			const request = bindingRequest([missing], { missingMode: 'create-stub' });

			await expect(importer.apply(context, request, sharedPlan())).rejects.toThrow(
				'Cannot share credential "missing-cred"',
			);
			expect(eventService.emit).not.toHaveBeenCalledWith('credentials-shared', expect.anything());
		});

		describe('unshareableStubs', () => {
			const receiver = { projectId: 'project-target', pendingCreation: false };
			const stub = (sourceId: string, ownerProjectId: string, ownerPendingCreation = false) => ({
				sourceId,
				ownerProjectId,
				ownerPendingCreation,
			});

			beforeEach(() => {
				licenseState.isSharingLicensed.mockReturnValue(true);
				vi.mocked(userHasScopes).mockResolvedValue(true);
			});

			it('returns every stub without the sharing licence', async () => {
				licenseState.isSharingLicensed.mockReturnValue(false);

				expect(
					await importer.unshareableStubs(user, receiver, [stub('a', 'p1'), stub('b', 'p1')]),
				).toEqual(['a', 'b']);
			});

			it('returns every stub when the user cannot list the receiving project', async () => {
				vi.mocked(userHasScopes).mockImplementation(
					async (_user, scopes) => !scopes.includes('project:list'),
				);

				expect(await importer.unshareableStubs(user, receiver, [stub('a', 'p1')])).toEqual(['a']);
				expect(userHasScopes).toHaveBeenCalledWith(user, ['project:list'], false, {
					projectId: 'project-target',
				});
			});

			it('skips the receiving project check when the import creates that project', async () => {
				vi.mocked(userHasScopes).mockImplementation(
					async (_user, scopes) => !scopes.includes('project:list'),
				);

				expect(
					await importer.unshareableStubs(user, { ...receiver, pendingCreation: true }, [
						stub('a', 'p1'),
					]),
				).toEqual([]);
			});

			it('returns the stubs of an owner project without credential:share, and checks each project once', async () => {
				vi.mocked(userHasScopes).mockImplementation(
					async (_user, scopes, _global, { projectId } = {}) =>
						!(scopes.includes('credential:share') && projectId === 'p1'),
				);

				expect(
					await importer.unshareableStubs(user, receiver, [
						stub('a', 'p1'),
						stub('b', 'p1'),
						stub('c', 'p2'),
						stub('d', 'p3', true),
					]),
				).toEqual(['a', 'b']);
				const shareChecks = vi
					.mocked(userHasScopes)
					.mock.calls.filter(([, scopes]) => scopes.includes('credential:share'));
				expect(shareChecks.map(([, , , options]) => options)).toEqual([
					{ projectId: 'p1' },
					{ projectId: 'p2' },
				]);
			});
		});
	});

	describe('conflict policy', () => {
		const EXPRESSION = '={{ $vars.githubToken }}';
		const requirement = packageCredential({
			id: 'cred-1',
			usedBy: [
				{ kind: 'workflow', id: 'wf-2' },
				{ kind: 'workflow', id: 'wf-1' },
			],
		});

		const packageFile = (overrides: Partial<SerializedCredential> = {}): SerializedCredential => ({
			id: 'cred-1',
			name: 'Source GitHub',
			type: 'githubApi',
			data: { accessToken: EXPRESSION },
			...overrides,
		});

		const destination = (overrides: Partial<CredentialsEntity> = {}) =>
			mock<CredentialsEntity>({
				id: 'cred-1',
				name: 'Source GitHub',
				type: 'githubApi',
				isManaged: false,
				isResolvable: false,
				isGlobal: false,
				usageScope: 'project',
				shared: [
					mock<SharedCredentials>({ role: 'credential:owner', projectId: targetProject.id }),
				],
				...overrides,
			});

		beforeEach(() => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([usable('cred-1')]);
			credentialsFinder.findCredentialIdsWithScopeForUser.mockImplementation(
				async (ids) => await Promise.resolve(new Set(ids)),
			);
		});

		it('keep-existing loads and decrypts nothing', async () => {
			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'keep-existing',
					packageCredentials: new Map([['cred-1', packageFile({ name: 'Renamed' })]]),
				}),
			);

			expect(result.successes).toEqual(new Map([['cred-1', 'cred-1']]));
			expect(result.candidates).toEqual([]);
			expect(result.updates).toEqual([]);
			expect(result.forbidden).toEqual([]);
			expect(credentialsFinder.findById).not.toHaveBeenCalled();
			expect(credentialsFinder.findCredentialIdsWithScopeForUser).not.toHaveBeenCalled();
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it('plans an update when the package value differs from the stored value', async () => {
			credentialsFinder.findById.mockResolvedValue(destination());
			credentialsService.decryptOrFail.mockResolvedValue({ accessToken: 'stored-secret' });

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'fail',
					packageCredentials: new Map([['cred-1', packageFile()]]),
				}),
			);

			const candidate = {
				sourceId: 'cred-1',
				targetId: 'cred-1',
				targetName: 'Source GitHub',
				targetType: 'githubApi',
				ownerProjectId: targetProject.id,
				name: 'Source GitHub',
				data: { accessToken: EXPRESSION },
				usedBy: [
					{ kind: 'workflow', id: 'wf-1' },
					{ kind: 'workflow', id: 'wf-2' },
				],
			};
			expect(result.candidates).toEqual([candidate]);
			expect(result.updates).toEqual([candidate]);
			expect(credentialsFinder.findById).toHaveBeenCalledWith('cred-1', {
				includeSharedProject: true,
			});
			expect(credentialsService.decryptOrFail).toHaveBeenCalledWith(expect.anything());
		});

		it('blocks when the stored data of a candidate is unreadable', async () => {
			credentialsFinder.findById.mockResolvedValue(destination());
			credentialsService.decryptOrFail.mockRejectedValue(unreadable());

			await expect(
				importer.plan(
					context,
					bindingRequest([requirement], {
						conflictPolicy: 'overwrite',
						packageCredentials: new Map([['cred-1', packageFile()]]),
					}),
				),
			).rejects.toThrow(UnprocessableRequestError);
		});

		it('treats a description-only difference as an update', async () => {
			credentialsFinder.findById.mockResolvedValue(destination({ description: 'Old' }));
			credentialsService.decryptOrFail.mockResolvedValue({ accessToken: EXPRESSION });

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'overwrite',
					packageCredentials: new Map([
						['cred-1', packageFile({ description: 'From the package' })],
					]),
				}),
			);

			expect(result.candidates).toHaveLength(1);
			expect(result.candidates[0].description).toBe('From the package');
			expect(result.updates).toHaveLength(1);
		});

		it('keeps an equal candidate out of the updates', async () => {
			credentialsFinder.findById.mockResolvedValue(destination());
			credentialsService.decryptOrFail.mockResolvedValue({
				accessToken: EXPRESSION,
				other: 'secret',
			});

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'overwrite',
					packageCredentials: new Map([['cred-1', packageFile()]]),
				}),
			);

			expect(result.candidates).toHaveLength(1);
			expect(result.updates).toEqual([]);
		});

		it('only binds a match without a package file', async () => {
			const result = await importer.plan(
				context,
				bindingRequest([requirement], { conflictPolicy: 'fail', packageCredentials: new Map() }),
			);

			expect(result.successes).toEqual(new Map([['cred-1', 'cred-1']]));
			expect(result.candidates).toEqual([]);
			expect(credentialsFinder.findById).not.toHaveBeenCalled();
		});

		it('only binds a match that is not an update candidate', async () => {
			credentialsFinder.findById.mockResolvedValue(destination({ isManaged: true }));

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'fail',
					packageCredentials: new Map([['cred-1', packageFile({ name: 'Renamed' })]]),
				}),
			);

			expect(result.candidates).toEqual([]);
			expect(result.updates).toEqual([]);
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it('reports a match in scope that the user cannot update as forbidden, and decrypts nothing', async () => {
			credentialsFinder.findById.mockResolvedValue(destination());
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'fail',
					packageCredentials: new Map([['cred-1', packageFile({ name: 'Renamed' })]]),
				}),
			);

			expect(result.successes).toEqual(new Map([['cred-1', 'cred-1']]));
			expect(result.candidates).toEqual([]);
			expect(result.updates).toEqual([]);
			expect(result.forbidden).toEqual([
				{
					sourceId: 'cred-1',
					targetId: 'cred-1',
					targetName: 'Source GitHub',
					usedBy: [
						{ kind: 'workflow', id: 'wf-1' },
						{ kind: 'workflow', id: 'wf-2' },
					],
				},
			]);
			expect(credentialsFinder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
				['cred-1'],
				user,
				['credential:update'],
			);
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it('needs no update scope for a match that the package leaves unchanged, and decrypts nothing', async () => {
			credentialsFinder.findById.mockResolvedValue(destination({ description: 'Shared' }));
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'overwrite',
					packageCredentials: new Map([
						['cred-1', packageFile({ data: undefined, description: 'Shared' })],
					]),
				}),
			);

			expect(result.forbidden).toEqual([]);
			expect(result.updates).toEqual([]);
			expect(result.candidates).toEqual([
				expect.objectContaining({ targetId: 'cred-1', name: 'Source GitHub' }),
			]);
			expect(result.candidates[0]).not.toHaveProperty('data');
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it.each([
			['a changed description', { data: undefined, description: 'From the package' }],
			['expression data, which it cannot compare without decrypting', {}],
		])(
			'reports a match that the user cannot update as forbidden when the package has %s',
			async (_case, overrides: Partial<SerializedCredential>) => {
				credentialsFinder.findById.mockResolvedValue(destination({ description: 'Shared' }));
				credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());

				const result = await importer.plan(
					context,
					bindingRequest([requirement], {
						conflictPolicy: 'overwrite',
						packageCredentials: new Map([['cred-1', packageFile(overrides)]]),
					}),
				);

				expect(result.forbidden).toEqual([expect.objectContaining({ targetId: 'cred-1' })]);
				expect(result.candidates).toEqual([]);
				expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
			},
		);

		it('only binds a match out of scope, and checks no permission for it', async () => {
			credentialsFinder.findById.mockResolvedValue(
				destination({
					shared: [
						mock<SharedCredentials>({ role: 'credential:owner', projectId: 'project-other' }),
					],
				}),
			);

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'overwrite',
					packageCredentials: new Map([['cred-1', packageFile({ name: 'Renamed' })]]),
				}),
			);

			expect(result.candidates).toEqual([]);
			expect(result.forbidden).toEqual([]);
			expect(credentialsFinder.findCredentialIdsWithScopeForUser).not.toHaveBeenCalled();
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it('only binds a match the finder does not return (an instance credential)', async () => {
			credentialsFinder.findById.mockResolvedValue(null);

			const result = await importer.plan(
				context,
				bindingRequest([requirement], {
					conflictPolicy: 'overwrite',
					packageCredentials: new Map([['cred-1', packageFile()]]),
				}),
			);

			expect(result.candidates).toEqual([]);
		});

		it('loads a destination once when two package credentials resolve to it', async () => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				usable('cred-target'),
			]);
			credentialsFinder.findById.mockResolvedValue(destination({ id: 'cred-target' }));
			credentialsService.decryptOrFail.mockResolvedValue({ accessToken: 'stored-secret' });
			const other = packageCredential({ id: 'cred-2' });

			const result = await importer.plan(
				context,
				bindingRequest([requirement, other], {
					conflictPolicy: 'overwrite',
					credentialBindings: new Map([
						['cred-1', 'cred-target'],
						['cred-2', 'cred-target'],
					]),
					packageCredentials: new Map([
						['cred-1', packageFile()],
						['cred-2', packageFile({ id: 'cred-2' })],
					]),
				}),
			);

			expect(result.candidates.map(({ sourceId }) => sourceId)).toEqual(['cred-1', 'cred-2']);
			expect(credentialsFinder.findById).toHaveBeenCalledTimes(1);
		});
	});

	describe('credential updates', () => {
		const EXPRESSION = '={{ $vars.githubToken }}';

		const update = (
			overrides: Partial<CredentialUpdateCandidate> = {},
		): CredentialUpdateCandidate => ({
			sourceId: 'cred-1',
			targetId: 'cred-1',
			targetName: 'GitHub',
			targetType: 'githubApi',
			ownerProjectId: targetProject.id,
			name: 'Renamed',
			data: { accessToken: EXPRESSION },
			usedBy: [{ kind: 'workflow', id: 'wf-1' }],
			...overrides,
		});

		const plan = (updates: CredentialUpdateCandidate[]): CredentialImportPlan => ({
			successes: new Map(updates.map(({ sourceId, targetId }) => [sourceId, targetId])),
			stubIds: new Map(),
			failures: [],
			candidates: updates,
			updates,
			forbidden: [],
			selected: { missing: [], updates: [], unchanged: [] },
		});

		const stored = (overrides: Partial<CredentialsEntity> = {}) =>
			mock<CredentialsEntity>({ id: 'cred-1', name: 'GitHub', type: 'githubApi', ...overrides });

		const storedData = {
			accessToken: 'stored-secret',
			server: 'https://api.github.com',
			oauthTokenData: { access_token: 'token' },
		};

		beforeEach(() => {
			credentialsFinder.findById.mockResolvedValue(stored());
			credentialsService.decryptOrFail.mockResolvedValue(storedData);
			// Plain objects: a mock would report every property as present.
			credentialsService.prepareUpdateData.mockImplementation(
				async (_user, data) => await Promise.resolve({ ...data } as unknown as CredentialsEntity),
			);
			credentialsService.createEncryptedData.mockImplementation(
				async (credential) =>
					await Promise.resolve({ ...credential, data: 'encrypted' } as ICredentialsDb),
			);
			credentialsService.update.mockResolvedValue(stored());
		});

		describe('assertCanUpdate', () => {
			it('prepares each update without writing it', async () => {
				await importer.assertCanUpdate(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				expect(credentialsFinder.findById).toHaveBeenCalledWith('cred-1', {
					includeSharedProject: true,
				});
				expect(credentialsService.decryptOrFail).toHaveBeenCalledWith(expect.anything());
				expect(credentialsService.prepareUpdateData).toHaveBeenCalledWith(
					user,
					{
						name: 'Renamed',
						type: 'githubApi',
						data: { accessToken: EXPRESSION, server: 'https://api.github.com' },
					},
					expect.objectContaining({ id: 'cred-1' }),
				);
				expect(credentialsService.createEncryptedData).not.toHaveBeenCalled();
				expect(credentialsService.update).not.toHaveBeenCalled();
			});

			it.each(['keep-existing', 'fail'] as const)('prepares nothing under %s', async (policy) => {
				await importer.assertCanUpdate(
					context,
					bindingRequest([], { conflictPolicy: policy }),
					plan([update()]),
				);

				expect(credentialsFinder.findById).not.toHaveBeenCalled();
				expect(credentialsService.prepareUpdateData).not.toHaveBeenCalled();
			});

			it('propagates an error of prepareUpdateData', async () => {
				const error = new ForbiddenError('No access to the external secrets provider');
				credentialsService.prepareUpdateData.mockRejectedValue(error);

				await expect(
					importer.assertCanUpdate(
						context,
						bindingRequest([], { conflictPolicy: 'overwrite' }),
						plan([update()]),
					),
				).rejects.toBe(error);
			});

			it('fails before it prepares an update when the stored data is unreadable', async () => {
				credentialsService.decryptOrFail.mockRejectedValue(unreadable());

				await expect(
					importer.assertCanUpdate(
						context,
						bindingRequest([], { conflictPolicy: 'overwrite' }),
						plan([update()]),
					),
				).rejects.toThrow(UnprocessableRequestError);
				expect(credentialsService.prepareUpdateData).not.toHaveBeenCalled();
			});

			it('prepares a destination once when two package credentials resolve to it', async () => {
				await importer.assertCanUpdate(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update(), update({ sourceId: 'cred-2' })]),
				);

				expect(credentialsService.prepareUpdateData).toHaveBeenCalledTimes(1);
			});

			it('fails when the destination no longer exists', async () => {
				credentialsFinder.findById.mockResolvedValue(null);

				await expect(
					importer.assertCanUpdate(
						context,
						bindingRequest([], { conflictPolicy: 'overwrite' }),
						plan([update()]),
					),
				).rejects.toThrow(NotFoundError);
			});
		});

		describe('applyUpdates', () => {
			it('writes the package name and the merged data, and keeps the other columns', async () => {
				const updated = await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				expect(updated).toEqual(['cred-1']);
				const written = { accessToken: EXPRESSION, server: 'https://api.github.com' };
				expect(credentialsService.createEncryptedData).toHaveBeenCalledWith({
					id: 'cred-1',
					name: 'Renamed',
					type: 'githubApi',
					data: written,
				});
				expect(credentialsService.update).toHaveBeenCalledWith(
					'cred-1',
					expect.objectContaining({ id: 'cred-1', name: 'Renamed', type: 'githubApi' }),
					{ kind: 'user', user },
					written,
					{ user },
				);
				const [, encrypted] = credentialsService.update.mock.calls[0];
				expect(encrypted).not.toHaveProperty('isGlobal');
				expect(encrypted).not.toHaveProperty('isResolvable');
				expect(encrypted).not.toHaveProperty('description');
			});

			it('emits credentials-updated for the written credential', async () => {
				credentialsService.update.mockResolvedValue(
					stored({ name: 'Renamed', isResolvable: false, description: 'Team token' }),
				);
				credentialsOverwrites.supportsManagedAuth.mockReturnValue(false);
				credentialsOverwrites.usesManagedAuth.mockReturnValue(false);
				credentialsOverwrites.getManagedAppVersion.mockReturnValue(2);

				await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				expect(eventService.emit).toHaveBeenCalledTimes(1);
				expect(eventService.emit).toHaveBeenCalledWith('credentials-updated', {
					user,
					credentialType: 'githubApi',
					credentialId: 'cred-1',
					credentialName: 'Renamed',
					credentialDescriptionLength: 10,
					isDynamic: false,
					usesExternalSecrets: false,
					jweEnabled: false,
					supportsManagedAuth: false,
					usesManagedAuth: false,
					managedAppVersion: 2,
				});
				expect(credentialsOverwrites.usesManagedAuth).toHaveBeenCalledWith('githubApi', {
					accessToken: EXPRESSION,
					server: 'https://api.github.com',
				});
			});

			it('adds the login of the operation context to the update event', async () => {
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				await importer.applyUpdates(
					{ ...context, ctx },
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				expect(eventService.emit).toHaveBeenCalledWith(
					'credentials-updated',
					expect.objectContaining({ credentialId: 'cred-1', loginId: 'login-1' }),
				);
			});

			it('reports external secrets in the written data', async () => {
				credentialsService.decryptOrFail.mockResolvedValue({ accessToken: 'stored-secret' });

				await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update({ data: { accessToken: '={{ $secrets.vault.githubToken }}' } })]),
				);

				expect(eventService.emit).toHaveBeenCalledWith(
					'credentials-updated',
					expect.objectContaining({ usesExternalSecrets: true }),
				);
			});

			it('leaves the stored token to prepareUpdateData', async () => {
				await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				const [, input, , options] = credentialsService.prepareUpdateData.mock.calls[0];
				expect(input.data).not.toHaveProperty('oauthTokenData');
				expect(options).toBeUndefined();
			});

			it('skips a destination that no longer differs', async () => {
				credentialsFinder.findById.mockResolvedValue(stored({ name: 'Renamed' }));
				credentialsService.decryptOrFail.mockResolvedValue({ accessToken: EXPRESSION });

				const updated = await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update()]),
				);

				expect(updated).toEqual([]);
				expect(credentialsService.prepareUpdateData).not.toHaveBeenCalled();
				expect(credentialsService.update).not.toHaveBeenCalled();
				expect(eventService.emit).not.toHaveBeenCalled();
			});

			it('writes one destination once across two scopes', async () => {
				const request = bindingRequest([], { conflictPolicy: 'overwrite' });
				const first = await importer.applyUpdates(context, request, plan([update()]));
				// The second scope reads what the first one wrote.
				credentialsFinder.findById.mockResolvedValue(stored({ name: 'Renamed' }));
				credentialsService.decryptOrFail.mockResolvedValue({
					...storedData,
					accessToken: EXPRESSION,
				});
				const second = await importer.applyUpdates(context, request, plan([update()]));

				expect(first).toEqual(['cred-1']);
				expect(second).toEqual([]);
				expect(credentialsService.update).toHaveBeenCalledTimes(1);
			});

			it('writes once and lists every package credential that resolves to the destination', async () => {
				const updated = await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: 'overwrite' }),
					plan([update(), update({ sourceId: 'cred-2' })]),
				);

				expect(updated).toEqual(['cred-1', 'cred-2']);
				expect(credentialsService.update).toHaveBeenCalledTimes(1);
				expect(eventService.emit).toHaveBeenCalledTimes(1);
			});

			it.each(['keep-existing', 'fail'] as const)('writes nothing under %s', async (policy) => {
				const updated = await importer.applyUpdates(
					context,
					bindingRequest([], { conflictPolicy: policy }),
					plan([update()]),
				);

				expect(updated).toEqual([]);
				expect(credentialsService.update).not.toHaveBeenCalled();
			});

			it('fails when the update finds no credential', async () => {
				credentialsService.update.mockResolvedValue(null);

				await expect(
					importer.applyUpdates(
						context,
						bindingRequest([], { conflictPolicy: 'overwrite' }),
						plan([update()]),
					),
				).rejects.toThrow(NotFoundError);
			});
		});
	});

	describe('create-with-values', () => {
		it('apply seeds a created credential from the requirement package data', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'created-1' } as never);

			const missingCredential = packageCredential({
				id: 'missing-cred',
				packageData: { token: '={{ $secrets.github.token }}' },
				packageDataIsComplete: true,
			});

			const result = await importer.apply(
				context,
				bindingRequest([missingCredential], { missingMode: 'create-with-values' }),
				{
					...emptyPlan(),
					stubIds: new Map([[missingCredential.id, missingCredential.id]]),
					failures: [notFoundFailure(missingCredential)],
				},
			);

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: 'missing-cred',
					name: 'Source GitHub',
					type: 'githubApi',
					projectId: 'project-target',
					data: { token: '={{ $secrets.github.token }}' },
				},
				user,
			);
			expect(result).toEqual({
				bindings: new Map([['missing-cred', 'created-1']]),
				matched: [],
				stubbed: [],
				seeded: ['missing-cred'],
				incomplete: [],
			});
		});

		it('apply falls back to an empty stub when the package carries no data', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'created-1' } as never);

			const withoutData = packageCredential({ id: 'no-data-cred' });
			const withEmptyData = packageCredential({ id: 'empty-data-cred', packageData: {} });

			const result = await importer.apply(
				context,
				bindingRequest([withoutData, withEmptyData], { missingMode: 'create-with-values' }),
				{
					...emptyPlan(),
					stubIds: new Map([
						[withoutData.id, withoutData.id],
						[withEmptyData.id, withEmptyData.id],
					]),
					failures: [notFoundFailure(withoutData), notFoundFailure(withEmptyData)],
				},
			);

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: 'no-data-cred',
					name: 'Source GitHub',
					type: 'githubApi',
					projectId: 'project-target',
				},
				user,
			);
			expect(result.stubbed).toEqual(['no-data-cred', 'empty-data-cred']);
			expect(result.seeded).toEqual([]);
		});

		it('apply never seeds under create-stub even when the package carries data', async () => {
			credentialsService.createStubCredential.mockResolvedValue({ id: 'created-1' } as never);

			const missingCredential = packageCredential({
				id: 'missing-cred',
				packageData: { token: '={{ $secrets.github.token }}' },
			});

			const result = await importer.apply(
				context,
				bindingRequest([missingCredential], { missingMode: 'create-stub' }),
				{
					...emptyPlan(),
					stubIds: new Map([[missingCredential.id, missingCredential.id]]),
					failures: [notFoundFailure(missingCredential)],
				},
			);

			expect(credentialsService.createStubCredential).toHaveBeenCalledWith(
				{
					id: 'missing-cred',
					name: 'Source GitHub',
					type: 'githubApi',
					projectId: 'project-target',
				},
				user,
			);
			expect(result.stubbed).toEqual(['missing-cred']);
			expect(result.seeded).toEqual([]);
			expect(result.incomplete).toEqual([]);
		});
	});

	describe('selected credentials', () => {
		const EXPRESSION = '={{ $vars.stripeKey }}';
		const selectedRequest = (
			credential: Partial<SerializedCredential> = {},
		): CredentialBindingRequest => ({
			...bindingRequest([]),
			selectedCredentials: [{ id: 'cred-sel', name: 'Stripe', type: 'stripeApi', ...credential }],
		});
		const owned = (projectId: string, name: string, overrides: Partial<CredentialsEntity> = {}) =>
			mock<CredentialsEntity>({
				id: 'cred-sel',
				name,
				type: 'stripeApi',
				description: null,
				isManaged: false,
				isResolvable: false,
				usageScope: 'project',
				shared: [{ role: 'credential:owner', projectId }] as SharedCredentials[],
				...overrides,
			});

		const denyScope = (denied: string) => {
			credentialsFinder.findCredentialIdsWithScopeForUser.mockImplementation(
				async (ids, _user, scopes) => new Set(scopes.includes(denied as never) ? [] : ids),
			);
		};

		beforeEach(() => {
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
				owned(targetProject.id, 'Stripe'),
			]);
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(['cred-sel']));
			credentialsService.decryptOrFail.mockResolvedValue({ apiKey: 'stored-secret' });
		});

		it('looks up unique IDs in one batch and keeps the request order', async () => {
			const credential = { id: 'cred-sel', name: 'Stripe', type: 'stripeApi' };
			const second = { ...credential, id: 'cred-second' };
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
				owned('project-other', 'Stripe', { id: second.id }),
				owned('project-other', 'Stripe'),
			]);

			const { selected } = await importer.plan(context, {
				...selectedRequest(),
				selectedCredentials: [credential, { ...credential, id: 'missing' }, second, credential],
			});

			expect(credentialsFinder.findProjectCredentialsByIds).toHaveBeenCalledExactlyOnceWith(
				['cred-sel', 'missing', 'cred-second'],
				{ includeSharedProject: true },
			);
			expect(credentialsFinder.findById).not.toHaveBeenCalled();
			expect(selected).toEqual({
				missing: ['missing'],
				updates: [],
				unchanged: ['cred-sel', 'cred-second', 'cred-sel'],
			});
		});

		it('never creates a missing credential', async () => {
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([]);
			const request = selectedRequest({ data: { apiKey: EXPRESSION } });
			const plan = await importer.plan(context, request);

			await importer.assertCanCreate(context, request, plan, false);
			const written = await importer.applyUpdates(context, request, plan);

			expect(written).toEqual([]);
			expect(credentialsService.assertCanCreateInProject).not.toHaveBeenCalled();
			expect(credentialsService.createStubCredential).not.toHaveBeenCalled();
		});

		it('plans no write for a credential that the package does not change', async () => {
			const { selected } = await importer.plan(context, selectedRequest());

			expect(selected.unchanged).toEqual(['cred-sel']);
			expect(selected.missing).toEqual([]);
			expect(selected.updates).toEqual([]);
		});

		it.each([
			['name', { name: 'Stripe live' }],
			['expression', { data: { apiKey: EXPRESSION } }],
			['description', { description: 'Payments' }],
		])('plans an update for a different %s', async (_field, changed) => {
			const { selected, forbidden } = await importer.plan(context, selectedRequest(changed));

			expect(selected.updates).toMatchObject([
				{ sourceId: 'cred-sel', targetId: 'cred-sel', targetName: 'Stripe', ...changed },
			]);
			expect(forbidden).toEqual([]);
		});

		it('keeps the stored settings and plans only the expressions of a plain write', async () => {
			credentialsService.decryptOrFail.mockResolvedValue({
				apiKey: 'a',
				allowedHttpRequestDomains: 'all',
			});

			const { selected } = await importer.plan(
				context,
				selectedRequest({
					data: { apiKey: EXPRESSION, allowedHttpRequestDomains: 'none', retries: 3, useSsl: true },
				}),
			);

			expect(selected.updates).toHaveLength(1);
			expect(selected.updates[0].data).toEqual({ apiKey: EXPRESSION });
		});

		it('plans no write when only a setting differs', async () => {
			credentialsService.decryptOrFail.mockResolvedValue({ useSsl: false });

			const { selected } = await importer.plan(
				context,
				selectedRequest({ data: { useSsl: true } }),
			);

			expect(selected.updates).toEqual([]);
			expect(selected.unchanged).toEqual(['cred-sel']);
		});

		it('writes name and description but no expressions for a package of another type', async () => {
			const { selected } = await importer.plan(
				context,
				selectedRequest({ type: 'otherApi', name: 'Stripe live', data: { apiKey: EXPRESSION } }),
			);

			expect(selected.updates).toHaveLength(1);
			expect(selected.updates[0]).toMatchObject({ name: 'Stripe live', targetType: 'stripeApi' });
			expect(selected.updates[0].data).toBeUndefined();
		});

		it('prepares a planned update before any write', async () => {
			const destination = owned(targetProject.id, 'Old name');
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([destination]);
			credentialsFinder.findById.mockResolvedValueOnce(destination);
			const plan = await importer.plan(context, selectedRequest());
			credentialsService.prepareUpdateData.mockRejectedValueOnce(new ForbiddenError('Not allowed'));

			await expect(importer.assertCanUpdate(context, selectedRequest(), plan)).rejects.toThrow(
				ForbiddenError,
			);
			expect(credentialsService.update).not.toHaveBeenCalled();
		});

		it('plans nothing for a credential that another project owns', async () => {
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
				owned('project-other', 'Old name'),
			]);

			const { selected } = await importer.plan(context, selectedRequest());

			expect(selected).toEqual({
				missing: [],
				updates: [],
				unchanged: ['cred-sel'],
			});
		});

		it.each([
			['managed', { isManaged: true }],
			['dynamic', { isResolvable: true }],
			['instance', { usageScope: 'instance' as const }],
		])('plans nothing and does not decrypt a %s credential', async (_kind, overrides) => {
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
				owned(targetProject.id, 'Old name', overrides),
			]);

			const { selected, forbidden } = await importer.plan(
				context,
				selectedRequest({ name: 'Stripe live', data: { apiKey: EXPRESSION } }),
			);

			expect(selected).toEqual({ missing: [], updates: [], unchanged: ['cred-sel'] });
			expect(forbidden).toEqual([]);
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		it('blocks a credential that the user cannot read, with the package name and no decrypt', async () => {
			credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
				owned(targetProject.id, 'Hidden name'),
			]);
			denyScope('credential:read');

			const { selected, forbidden } = await importer.plan(context, selectedRequest());

			expect(selected.updates).toEqual([]);
			expect(selected.unchanged).toEqual([]);
			expect(forbidden).toEqual([
				{ sourceId: 'cred-sel', targetId: 'cred-sel', targetName: 'Stripe', usedBy: [] },
			]);
			expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
		});

		describe('when the user cannot update the credential', () => {
			beforeEach(() => {
				denyScope('credential:update');
			});

			it.each([
				['name', { name: 'Stripe live' }],
				['description', { description: 'Payments' }],
				['expression', { data: { apiKey: EXPRESSION } }],
			])('blocks a different %s, which it cannot compare without a read', async (_f, changed) => {
				const { selected, forbidden } = await importer.plan(context, selectedRequest(changed));

				expect(selected.unchanged).toEqual([]);
				expect(forbidden).toHaveLength(1);
				expect(credentialsService.decryptOrFail).not.toHaveBeenCalled();
			});

			it('sees an equal name and description and no expression as unchanged', async () => {
				credentialsFinder.findProjectCredentialsByIds.mockResolvedValue([
					owned(targetProject.id, 'Stripe', { description: 'Payments' }),
				]);

				const { selected, forbidden } = await importer.plan(
					context,
					selectedRequest({ description: 'Payments' }),
				);

				expect(selected.unchanged).toEqual(['cred-sel']);
				expect(forbidden).toEqual([]);
			});
		});
	});
});
