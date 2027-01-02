import type { EventService } from '@n8n/backend-services';
import { ProjectNotFoundError } from '@n8n/backend-services';
import type { OperationContext, ProjectRepository, TransactionRunner } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import type { NodeLoader } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { NodeTypes } from '@/node-types';

import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND } from '../constants';
import type { TypeAvailabilityPolicyAttachmentRepository } from '../database/repositories/type-availability-policy-attachment.repository';
import type { TypeAvailabilityPolicyScopeRepository } from '../database/repositories/type-availability-policy-scope.repository';
import type { TypeAvailabilityPolicyRepository } from '../database/repositories/type-availability-policy.repository';
import { TypeAvailabilityPolicy } from '../database/entities/type-availability-policy.entity';
import { TypeAvailabilityPolicyScope } from '../database/entities/type-availability-policy-scope.entity';
import {
	unconfiguredScope,
	type EffectivePolicy,
	type ProjectEffectivePolicy,
} from '../effective-policy';
import type { ListTypes } from '../listed-node-types';
import type { PolicyAttachment, PolicyRule } from '../policy-rule.types';
import type { TypeAvailabilityPolicySnapshot } from '../type-availability-policy-snapshot';
import {
	PERSONAL_PROJECT_POLICY,
	TypeAvailabilityPolicyService,
	type ComposedTypeVerdict,
} from '../type-availability-policy.service';

const KIND = 'node-types';
const ROOT: OperationContext = {};

/**
 * A loader that has loaded `packageName`, with no nodes or credentials unless overridden.
 *
 * Built via `Object.assign` on an empty mock, not a `mock<NodeLoader>({...})` partial: the
 * mock's deep-partial typing does not converge on `NodeLoader['types']`'s node/credential
 * description unions (same pitfall noted for `INodeType` in test/integration/shared/utils).
 */
function makeLoader(packageName: string, overrides: Partial<NodeLoader> = {}): NodeLoader {
	const loader = mock<NodeLoader>();
	return Object.assign(loader, {
		packageName,
		known: { nodes: {}, credentials: {} },
		...overrides,
	});
}

const RULE: PolicyRule = {
	id: 'r1',
	action: 'deny',
	selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
};

const RULE_2: PolicyRule = { ...RULE, id: 'r2' };

const DELEGATE_RULE: PolicyRule = {
	id: 'r-delegate',
	action: 'delegate',
	selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
};

const DELEGATE_RULE_AT_PROJECT_SCOPE = 'A rule cannot use action "delegate" at project scope';

function makeScope(overrides: Partial<TypeAvailabilityPolicyScope> = {}) {
	return Object.assign(new TypeAvailabilityPolicyScope(), {
		id: 'scope-1',
		kind: KIND,
		projectId: null,
		defaultAction: 'allow',
		version: 1,
		updatedBy: 'user-1',
		...overrides,
	});
}

function makePolicy(overrides: Partial<TypeAvailabilityPolicy> = {}) {
	return Object.assign(new TypeAvailabilityPolicy(), {
		id: 'policy-1',
		kind: KIND,
		rules: [RULE],
		version: 1,
		updatedBy: 'user-1',
		...overrides,
	});
}

const PROJECT_ID = 'project-1';
const BOTH_KINDS = [NODE_TYPES_KIND, CREDENTIAL_TYPES_KIND];

const projectScopeOf = (kind: string) =>
	makeScope({ id: `scope-${kind}`, kind, projectId: PROJECT_ID, version: 1 });

describe('TypeAvailabilityPolicyService', () => {
	const policyRepository = mock<TypeAvailabilityPolicyRepository>();
	const scopeRepository = mock<TypeAvailabilityPolicyScopeRepository>();
	const attachmentRepository = mock<TypeAvailabilityPolicyAttachmentRepository>();
	const transactionRunner = mock<TransactionRunner>();
	const eventService = mock<EventService>();
	const snapshot = mock<TypeAvailabilityPolicySnapshot>();
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
	const nodeTypes = mock<NodeTypes>();
	const projectRepository = mock<ProjectRepository>();

	const service = new TypeAvailabilityPolicyService(
		policyRepository,
		scopeRepository,
		attachmentRepository,
		transactionRunner,
		eventService,
		snapshot,
		loadNodesAndCredentials,
		nodeTypes,
		projectRepository,
	);

	const arrangeTeamProject = () =>
		projectRepository.findTypesByIds.mockResolvedValue([{ id: PROJECT_ID, type: 'team' }]);

	/** `createScopeIfAbsent` reports a new row for the kinds in `missing`, an existing one otherwise. */
	const arrangeProjectScopes = (missing: string[]) =>
		scopeRepository.createScopeIfAbsent.mockImplementation(async ({ kind }) => ({
			scope: projectScopeOf(kind),
			created: missing.includes(kind),
		}));

	beforeEach(() => {
		vi.clearAllMocks();
		// An unloaded snapshot, so evaluations read the mocked repositories.
		snapshot.read.mockReturnValue(null);
		snapshot.projectScopes.mockReturnValue(null);
		snapshot.refreshAfterWrite.mockResolvedValue(undefined);
		transactionRunner.run.mockImplementation(async (_ctx, fn) => await fn(ROOT));
		// Every project id in these tests names a team project unless a test says otherwise.
		projectRepository.findTypesByIds.mockImplementation(async (ids) =>
			ids.map((id) => ({ id, type: 'team' as const })),
		);
		// Every fixture rule names `n8n-nodes-base`, so it must resolve as an installed package.
		loadNodesAndCredentials.loaders = { 'n8n-nodes-base': makeLoader('n8n-nodes-base') };
		// Fixture `name` rules name Slack, so it must resolve as a loaded node.
		Object.defineProperty(loadNodesAndCredentials, 'knownNodes', {
			configurable: true,
			value: { 'n8n-nodes-base.slack': { className: '', sourcePath: '' } },
		});
		nodeTypes.resolveBaseName.mockImplementation((name) => ({
			baseName: name,
			isSyntheticTool: false,
		}));
	});

	describe('getEffectivePolicy', () => {
		it('reports allow-all at version 0 without creating a scope row', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);

			const result = await service.getEffectivePolicy(KIND, null);

			expect(result).toEqual({
				scopeId: null,
				kind: KIND,
				projectId: null,
				defaultAction: 'allow',
				version: 0,
				rules: [],
				attachments: [],
			});
			expect(scopeRepository.createScopeIfAbsent).not.toHaveBeenCalled();
			expect(attachmentRepository.listAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('flattens attachments in floor-then-priority order', async () => {
			const scope = makeScope({ defaultAction: 'deny', version: 3 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			const floorRule: PolicyRule = {
				id: 'floor',
				action: 'allow',
				selector: { kind: 'package', value: 'n8n-nodes-base' },
			};
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'normal', rules: [RULE], priority: 0, isFloor: false },
				{ policyId: 'floor', rules: [floorRule], priority: 0, isFloor: true },
			]);

			const result = await service.getEffectivePolicy(KIND, null);

			expect(result.rules).toEqual([floorRule, RULE]);
			expect(result.defaultAction).toBe('deny');
			expect(result.version).toBe(3);
		});
	});

	describe('getAttachments', () => {
		it.each([
			[KIND, null],
			[KIND, 'project-1'],
			[CREDENTIAL_TYPES_KIND, null],
			[CREDENTIAL_TYPES_KIND, 'project-1'],
		])('reads %s attachments for project %s in evaluation order', async (kind, projectId) => {
			const ctx: OperationContext = {};
			const scope = makeScope({ kind, projectId, version: 7 });
			const normalLate: PolicyAttachment = {
				policyId: 'normal-late',
				rules: [RULE],
				priority: 10,
				isFloor: false,
			};
			const floorLate: PolicyAttachment = {
				policyId: 'floor-late',
				rules: [],
				priority: 20,
				isFloor: true,
			};
			const normalEarly: PolicyAttachment = {
				policyId: 'normal-early',
				rules: [],
				priority: -5,
				isFloor: false,
			};
			const floorEarly: PolicyAttachment = {
				policyId: 'floor-early',
				rules: [RULE],
				priority: 0,
				isFloor: true,
			};
			const stored = [normalLate, floorLate, normalEarly, floorEarly];
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue(stored);

			const result = await service.getAttachments(kind, scope.id, ctx);

			expect(result).toEqual({
				attachments: [floorEarly, floorLate, normalEarly, normalLate],
				version: 7,
			});
			expect(stored).toEqual([normalLate, floorLate, normalEarly, floorEarly]);
			expect(scopeRepository.findScopeByIdAndKind).toHaveBeenCalledWith(scope.id, kind, ctx);
			expect(attachmentRepository.listAttachmentsForScope).toHaveBeenCalledWith(scope.id, ctx);
			expect(scopeRepository.findScopeByIdAndKind.mock.invocationCallOrder[0]).toBeLessThan(
				attachmentRepository.listAttachmentsForScope.mock.invocationCallOrder[0],
			);
			expect(transactionRunner.run).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(snapshot.read).not.toHaveBeenCalled();
			expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
		});

		it.each([KIND, CREDENTIAL_TYPES_KIND])('rejects an unknown scope for %s', async (kind) => {
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(null);

			await expect(service.getAttachments(kind, 'missing')).rejects.toThrow(NotFoundError);
			expect(attachmentRepository.listAttachmentsForScope).not.toHaveBeenCalled();
		});

		it.each([KIND, CREDENTIAL_TYPES_KIND])(
			'rejects a scope of another kind for %s',
			async (kind) => {
				const otherKind = kind === KIND ? CREDENTIAL_TYPES_KIND : KIND;
				const scope = makeScope({ kind: otherKind });
				scopeRepository.findScopeByIdAndKind.mockImplementation(async (id, requestedKind) =>
					id === scope.id && requestedKind === scope.kind ? scope : null,
				);

				await expect(service.getAttachments(kind, scope.id)).rejects.toThrow(NotFoundError);
				expect(scopeRepository.findScopeByIdAndKind).toHaveBeenCalledWith(scope.id, kind, {});
				expect(attachmentRepository.listAttachmentsForScope).not.toHaveBeenCalled();
			},
		);
	});

	describe('setDefaultAction', () => {
		it('rejects a delegate defaultAction at project scope before opening a transaction', async () => {
			await expect(
				service.setDefaultAction(KIND, 'project-1', 'delegate', 0, 'user-1'),
			).rejects.toThrow('defaultAction cannot be "delegate" at project scope');

			expect(transactionRunner.run).not.toHaveBeenCalled();
			expect(scopeRepository.findScopeByKindAndProject).not.toHaveBeenCalled();
		});

		it('rejects a personal project before opening a transaction', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([{ id: 'project-1', type: 'personal' }]);

			await expect(
				service.setDefaultAction(KIND, 'project-1', 'deny', 0, 'user-1'),
			).rejects.toThrow(PERSONAL_PROJECT_POLICY);

			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('still allows a delegate defaultAction at instance scope', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ defaultAction: 'delegate', version: 1 }),
				created: true,
			});

			await expect(
				service.setDefaultAction(KIND, null, 'delegate', 0, 'user-1'),
			).resolves.not.toThrow();
		});

		it('throws ConflictError on a stale version and writes nothing', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ version: 2 }));

			await expect(service.setDefaultAction(KIND, null, 'deny', 1, 'user-2')).rejects.toThrow(
				ConflictError,
			);

			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(
				KIND,
				null,
				ROOT,
				true,
			);
			expect(scopeRepository.createScopeIfAbsent).not.toHaveBeenCalled();
			expect(scopeRepository.updateDefaultAction).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws ConflictError when a racing first write created the scope first', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ defaultAction: 'allow', version: 1 }),
				created: false,
			});

			await expect(service.setDefaultAction(KIND, null, 'deny', 0, 'user-2')).rejects.toThrow(
				ConflictError,
			);

			expect(scopeRepository.updateDefaultAction).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('lazily creates the scope on first write and emits once', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			const created = makeScope({ defaultAction: 'deny', version: 1 });
			scopeRepository.createScopeIfAbsent.mockResolvedValue({ scope: created, created: true });

			const result = await service.setDefaultAction(KIND, null, 'deny', 0, 'user-2');

			expect(result).toBe(created);
			expect(scopeRepository.createScopeIfAbsent).toHaveBeenCalledWith(
				{ kind: KIND, projectId: null, defaultAction: 'deny', updatedBy: 'user-2' },
				ROOT,
			);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-scope-updated', {
				updatedBy: 'user-2',
				kind: KIND,
				projectId: null,
				scopeId: created.id,
				before: null,
				after: { defaultAction: 'deny', version: 1 },
			});
		});

		it('updates an existing scope and emits before/after', async () => {
			const existing = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(existing);
			const updated = makeScope({ defaultAction: 'deny', version: 2 });
			scopeRepository.updateDefaultAction.mockResolvedValue(updated);

			await service.setDefaultAction(KIND, null, 'deny', 1, 'user-2');

			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-scope-updated', {
				updatedBy: 'user-2',
				kind: KIND,
				projectId: null,
				scopeId: updated.id,
				before: { defaultAction: 'allow', version: 1 },
				after: { defaultAction: 'deny', version: 2 },
			});
		});

		it('falls back to the pre-update scope when the update unexpectedly finds no row', async () => {
			const existing = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(existing);
			scopeRepository.updateDefaultAction.mockResolvedValue(null);

			const result = await service.setDefaultAction(KIND, null, 'deny', 1, 'user-2');

			expect(result).toBe(existing);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-scope-updated', {
				updatedBy: 'user-2',
				kind: KIND,
				projectId: null,
				scopeId: existing.id,
				before: { defaultAction: 'allow', version: 1 },
				after: { defaultAction: 'allow', version: 1 },
			});
		});
	});

	describe('createPolicyDocument', () => {
		it('creates the document and emits once', async () => {
			const created = makePolicy();
			policyRepository.createPolicy.mockResolvedValue(created);

			const { policy, warnings } = await service.createPolicyDocument(KIND, [RULE], 'user-1');

			expect(policy).toBe(created);
			expect(warnings).toEqual([]);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-document-created', {
				updatedBy: 'user-1',
				kind: KIND,
				policyId: created.id,
				origin: 'document-api',
				after: { rules: created.rules, version: created.version },
			});
		});

		it('tags the audit event with the credential-types kind for a credential policy write', async () => {
			const created = makePolicy({ kind: CREDENTIAL_TYPES_KIND });
			policyRepository.createPolicy.mockResolvedValue(created);

			await service.createPolicyDocument(CREDENTIAL_TYPES_KIND, [RULE], 'user-1');

			expect(eventService.emit).toHaveBeenCalledWith(
				'node-type-policy-document-created',
				expect.objectContaining({ kind: CREDENTIAL_TYPES_KIND }),
			);
		});

		it('surfaces shadow-lint warnings without rejecting the write', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			const shadowed: PolicyRule = {
				id: 'r2',
				action: 'allow',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			};

			const { warnings } = await service.createPolicyDocument(KIND, [RULE, shadowed], 'user-1');

			expect(warnings).toEqual([{ kind: 'shadowed', ruleId: 'r2', shadowedByRuleId: 'r1' }]);
			expect(policyRepository.createPolicy).toHaveBeenCalled();
		});

		it('saves a package rule naming a package that is not installed, with a warning', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-not-installed' },
			};

			const { warnings } = await service.createPolicyDocument(KIND, [rule], 'user-1');

			expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r1' }]);
			expect(policyRepository.createPolicy).toHaveBeenCalled();
		});

		it('saves a name rule naming a node type that is not loaded, with a warning', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.notLoaded' },
			};

			const { warnings } = await service.createPolicyDocument(KIND, [rule], 'user-1');

			expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r1' }]);
		});

		it('checks a synthetic tool variant rule against its base node', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName: name.replace(/Tool$/, ''),
				isSyntheticTool: name.endsWith('Tool'),
			}));
			const rules: PolicyRule[] = [
				{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'n8n-nodes-base.slackTool' } },
				{ id: 'r2', action: 'deny', selector: { kind: 'name', value: 'n8n-nodes-base.fooTool' } },
			];

			const { warnings } = await service.createPolicyDocument(KIND, rules, 'user-1');

			expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r2' }]);
		});

		it('lists a shadowed warning before a notLoaded warning for the same rule, in rule order', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			const missing = (id: string): PolicyRule => ({
				id,
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.notLoaded' },
			});

			const { warnings } = await service.createPolicyDocument(
				KIND,
				[missing('r1'), RULE_2, missing('r3')],
				'user-1',
			);

			expect(warnings).toEqual([
				{ kind: 'notLoaded', ruleId: 'r1' },
				{ kind: 'shadowed', ruleId: 'r3', shadowedByRuleId: 'r1' },
				{ kind: 'notLoaded', ruleId: 'r3' },
			]);
		});

		describe('extends rules', () => {
			const familyRule = (id: string, value: string): PolicyRule => ({
				id,
				action: 'deny',
				selector: { kind: 'extends', value },
			});

			beforeEach(() => {
				Object.defineProperty(loadNodesAndCredentials, 'knownCredentials', {
					configurable: true,
					value: {
						oAuth2Api: { className: '', sourcePath: '' },
						googleSheetsOAuth2Api: { className: '', sourcePath: '', extends: ['oAuth2Api'] },
					},
				});
			});

			afterEach(() => {
				delete (loadNodesAndCredentials as { knownCredentials?: unknown }).knownCredentials;
			});

			it('rejects an extends rule in a node type policy', async () => {
				await expect(
					service.createPolicyDocument(KIND, [familyRule('r1', 'oAuth2Api')], 'user-1'),
				).rejects.toThrow('An "extends" rule is only valid in a credential type policy');
				expect(policyRepository.createPolicy).not.toHaveBeenCalled();
			});

			it('saves an extends rule naming a credential type that is not installed, with a warning', async () => {
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ kind: CREDENTIAL_TYPES_KIND }),
				);

				const { warnings } = await service.createPolicyDocument(
					CREDENTIAL_TYPES_KIND,
					[familyRule('r1', 'notLoadedApi')],
					'user-1',
				);

				expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r1' }]);
			});

			it('saves a credential name rule naming a type that is not installed, with a warning', async () => {
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ kind: CREDENTIAL_TYPES_KIND }),
				);
				const rule: PolicyRule = {
					id: 'r1',
					action: 'deny',
					selector: { kind: 'name', value: 'notLoadedApi' },
				};

				const { warnings } = await service.createPolicyDocument(
					CREDENTIAL_TYPES_KIND,
					[rule],
					'user-1',
				);

				expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r1' }]);
			});

			it('warns about a derived-type rule placed after the family rule that covers it', async () => {
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ kind: CREDENTIAL_TYPES_KIND }),
				);
				const allowSheets: PolicyRule = {
					id: 'r2',
					action: 'allow',
					selector: { kind: 'name', value: 'googleSheetsOAuth2Api' },
				};

				const { warnings } = await service.createPolicyDocument(
					CREDENTIAL_TYPES_KIND,
					[familyRule('r1', 'oAuth2Api'), allowSheets],
					'user-1',
				);

				expect(warnings).toEqual([{ kind: 'shadowed', ruleId: 'r2', shadowedByRuleId: 'r1' }]);
			});
		});

		it('accepts a package rule naming an installed package', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-base' },
			};

			await expect(service.createPolicyDocument(KIND, [rule], 'user-1')).resolves.toBeDefined();
		});

		it('rejects a node type rule naming a credential-only node, and names the rule to write instead', async () => {
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-creds-base.virusTotalApi' },
			};

			await expect(service.createPolicyDocument(KIND, [rule], 'user-1')).rejects.toThrow(
				'Node type rule names the credential-only node "n8n-creds-base.virusTotalApi", which is HTTP Request with a credential attached. Write a credential type rule on "virusTotalApi" instead.',
			);
			expect(policyRepository.createPolicy).not.toHaveBeenCalled();
		});

		it('accepts a credential type rule on the type a credential-only node wraps', async () => {
			policyRepository.createPolicy.mockResolvedValue(makePolicy({ kind: CREDENTIAL_TYPES_KIND }));
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'name', value: 'virusTotalApi' },
			};

			await expect(
				service.createPolicyDocument(CREDENTIAL_TYPES_KIND, [rule], 'user-1'),
			).resolves.toBeDefined();
		});

		it('rejects a package rule on the credential-only prefix, which no loader provides', async () => {
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-creds-base' },
			};

			await expect(service.createPolicyDocument(KIND, [rule], 'user-1')).rejects.toThrow(
				'Package rule names "n8n-creds-base", which no package provides. Write a credential type rule instead.',
			);
			expect(policyRepository.createPolicy).not.toHaveBeenCalled();
		});
	});

	describe('updatePolicyDocument', () => {
		beforeEach(() => {
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([]);
			scopeRepository.lockScopesByIds.mockResolvedValue([]);
			scopeRepository.containsProjectScope.mockResolvedValue(false);
		});

		it('keeps accepting edits to a document whose package rule names an uninstalled package', async () => {
			const missingPackage: PolicyRule = {
				id: 'r-missing',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-mcp' },
			};
			policyRepository.findByIdAndKind.mockResolvedValue(
				makePolicy({ rules: [missingPackage], version: 1 }),
			);
			policyRepository.updateRules.mockResolvedValue(
				makePolicy({ rules: [missingPackage, RULE], version: 2 }),
			);

			const { warnings } = await service.updatePolicyDocument(
				KIND,
				'policy-1',
				[missingPackage, RULE],
				1,
				'user-1',
			);

			expect(warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r-missing' }]);
			expect(policyRepository.updateRules).toHaveBeenCalled();
		});

		it('rejects a node type rule naming a credential-only node, before opening a transaction', async () => {
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-creds-base.virusTotalApi' },
			};

			await expect(
				service.updatePolicyDocument(KIND, 'policy-1', [rule], 1, 'user-1'),
			).rejects.toThrow('Node type rule names the credential-only node');
			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('rejects a delegate rule when the document is attached to a project scope, before reading it', async () => {
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);
			scopeRepository.containsProjectScope.mockResolvedValue(true);

			await expect(
				service.updatePolicyDocument(KIND, 'policy-1', [DELEGATE_RULE], 1, 'user-2'),
			).rejects.toThrow(DELEGATE_RULE_AT_PROJECT_SCOPE);

			expect(scopeRepository.containsProjectScope).toHaveBeenCalledWith(['scope-1'], ROOT);
			expect(policyRepository.findByIdAndKind).not.toHaveBeenCalled();
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('still accepts a delegate rule when the document is attached to instance scope only', async () => {
			const before = makePolicy({ rules: [], version: 1 });
			policyRepository.findByIdAndKind.mockResolvedValue(before);
			policyRepository.updateRules.mockResolvedValue(
				makePolicy({ rules: [DELEGATE_RULE], version: 2 }),
			);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);
			scopeRepository.containsProjectScope.mockResolvedValue(false);

			await expect(
				service.updatePolicyDocument(KIND, before.id, [DELEGATE_RULE], 1, 'user-2'),
			).resolves.not.toThrow();

			expect(policyRepository.updateRules).toHaveBeenCalledWith(
				before.id,
				[DELEGATE_RULE],
				'user-2',
				ROOT,
			);
		});

		it('does not look up the scope kinds when the rules carry no delegate', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [], version: 1 }));
			policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [RULE], version: 2 }));
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);

			await service.updatePolicyDocument(KIND, 'policy-1', [RULE], 1, 'user-2');

			expect(scopeRepository.containsProjectScope).not.toHaveBeenCalled();
		});

		it('throws NotFoundError when the document does not exist', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(null);

			await expect(
				service.updatePolicyDocument(KIND, 'missing', [RULE], 0, 'user-1'),
			).rejects.toThrow(NotFoundError);
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
		});

		it('throws ConflictError on a stale version and writes nothing', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ version: 2 }));

			await expect(
				service.updatePolicyDocument(KIND, 'policy-1', [RULE], 1, 'user-2'),
			).rejects.toThrow(ConflictError);

			expect(policyRepository.findByIdAndKind).toHaveBeenCalledWith('policy-1', KIND, ROOT, true);
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersions).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('locks the attached scopes before the document, then bumps them and emits once', async () => {
			const before = makePolicy({ rules: [], version: 1 });
			policyRepository.findByIdAndKind.mockResolvedValue(before);
			const after = makePolicy({ rules: [RULE], version: 2 });
			policyRepository.updateRules.mockResolvedValue(after);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-2', 'scope-1']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1', 'scope-2']);

			await service.updatePolicyDocument(KIND, before.id, [RULE], 1, 'user-2');

			expect(scopeRepository.lockScopesByIds).toHaveBeenCalledWith(['scope-2', 'scope-1'], ROOT);
			expect(scopeRepository.lockScopesByIds.mock.invocationCallOrder[0]).toBeLessThan(
				policyRepository.findByIdAndKind.mock.invocationCallOrder[0],
			);
			expect(scopeRepository.bumpVersions).toHaveBeenCalledWith(['scope-1', 'scope-2'], ROOT);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-document-updated', {
				updatedBy: 'user-2',
				kind: KIND,
				policyId: before.id,
				origin: 'document-api',
				before: { rules: [], version: 1 },
				after: { rules: [RULE], version: 2 },
			});
		});

		it('does not bump the attached scopes when the rules are unchanged', async () => {
			const unchanged = makePolicy({ rules: [RULE], version: 1 });
			policyRepository.findByIdAndKind.mockResolvedValue(unchanged);
			policyRepository.updateRules.mockResolvedValue(unchanged);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);

			await service.updatePolicyDocument(KIND, unchanged.id, [RULE], 1, 'user-2');

			expect(scopeRepository.bumpVersions).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledTimes(1);
		});

		it('throws NotFoundError when the update unexpectedly finds no row', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ version: 1 }));
			policyRepository.updateRules.mockResolvedValue(null);

			await expect(
				service.updatePolicyDocument(KIND, 'policy-1', [RULE], 1, 'user-2'),
			).rejects.toThrow(NotFoundError);

			expect(scopeRepository.bumpVersions).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws ConflictError when a scope was attached after the scopes were locked', async () => {
			const before = makePolicy({ rules: [], version: 1 });
			policyRepository.findByIdAndKind.mockResolvedValue(before);
			policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [RULE], version: 2 }));
			attachmentRepository.listScopeIdsAttachedToPolicy
				.mockResolvedValueOnce(['scope-1'])
				.mockResolvedValueOnce(['scope-1', 'scope-2']);
			scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);

			await expect(
				service.updatePolicyDocument(KIND, before.id, [RULE], 1, 'user-2'),
			).rejects.toThrow(ConflictError);

			expect(scopeRepository.bumpVersions).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('deletePolicyDocument', () => {
		it('throws NotFoundError when the document does not exist', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(null);

			await expect(service.deletePolicyDocument(KIND, 'missing', 'user-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(attachmentRepository.listScopeIdsAttachedToPolicy).not.toHaveBeenCalled();
		});

		it('throws ConflictError when still attached, and never calls delete', async () => {
			const existing = makePolicy();
			policyRepository.findByIdAndKind.mockResolvedValue(existing);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1', 'scope-2']);

			await expect(service.deletePolicyDocument(KIND, existing.id, 'user-1')).rejects.toThrow(
				ConflictError,
			);
			expect(policyRepository.deletePolicy).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('deletes and emits once when detached', async () => {
			const existing = makePolicy();
			policyRepository.findByIdAndKind.mockResolvedValue(existing);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([]);

			await service.deletePolicyDocument(KIND, existing.id, 'user-1');

			expect(policyRepository.findByIdAndKind).toHaveBeenCalledWith(existing.id, KIND, ROOT, true);
			expect(policyRepository.deletePolicy).toHaveBeenCalledWith(existing.id, ROOT);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-document-deleted', {
				updatedBy: 'user-1',
				kind: KIND,
				policyId: existing.id,
				before: { rules: existing.rules, version: existing.version },
			});
		});
	});

	describe('deleteProjectPolicy', () => {
		const PROJECT_ID = 'project-1';
		const nodeScope = makeScope({
			id: 'scope-node',
			kind: NODE_TYPES_KIND,
			projectId: PROJECT_ID,
			version: 3,
		});
		const credentialScope = makeScope({
			id: 'scope-credential',
			kind: CREDENTIAL_TYPES_KIND,
			projectId: PROJECT_ID,
			version: 2,
		});
		const nodeDocument = makePolicy({ id: 'policy-node', kind: NODE_TYPES_KIND });
		const credentialDocument = makePolicy({
			id: 'policy-credential',
			kind: CREDENTIAL_TYPES_KIND,
			rules: [],
		});
		const attachment = (policy: TypeAvailabilityPolicy): PolicyAttachment => ({
			policyId: policy.id,
			rules: policy.rules,
			priority: 0,
			isFloor: false,
		});

		const arrangeScopes = (
			node: TypeAvailabilityPolicyScope | null,
			credential: TypeAvailabilityPolicyScope | null,
		) => {
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (kind) =>
				kind === NODE_TYPES_KIND ? node : credential,
			);
		};

		const arrangeBothKinds = () => {
			arrangeScopes(nodeScope, credentialScope);
			attachmentRepository.listAttachmentsForScopes.mockResolvedValue(
				new Map([
					[nodeScope.id, [attachment(nodeDocument)]],
					[credentialScope.id, [attachment(credentialDocument)]],
				]),
			);
		};

		it('throws NotFoundError when the project has no scope of either kind', async () => {
			arrangeScopes(null, null);

			await expect(
				service.deleteProjectPolicy(
					PROJECT_ID,
					{ [NODE_TYPES_KIND]: 4, [CREDENTIAL_TYPES_KIND]: 4 },
					'user-1',
				),
			).rejects.toThrow(NotFoundError);
			expect(scopeRepository.deleteScope).not.toHaveBeenCalled();
			expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it.each([
			{ stale: 'node types', versions: { [NODE_TYPES_KIND]: 2, [CREDENTIAL_TYPES_KIND]: 2 } },
			{ stale: 'credential types', versions: { [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 1 } },
		])(
			'throws ConflictError on a stale $stale version and deletes nothing',
			async ({ versions }) => {
				arrangeBothKinds();

				await expect(service.deleteProjectPolicy(PROJECT_ID, versions, 'user-1')).rejects.toThrow(
					ConflictError,
				);
				expect(scopeRepository.deleteScope).not.toHaveBeenCalled();
				expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
				expect(eventService.emit).not.toHaveBeenCalled();
			},
		);

		it('names the stale kind in the conflict message', async () => {
			arrangeBothKinds();

			await expect(
				service.deleteProjectPolicy(
					PROJECT_ID,
					{ [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 1 },
					'user-1',
				),
			).rejects.toThrow(
				'The credential-types policy scope has changed since it was last read (expected version 1, found 2)',
			);
		});

		it('expects version 0 for a kind with no scope', async () => {
			arrangeScopes(nodeScope, null);
			attachmentRepository.listAttachmentsForScopes.mockResolvedValue(new Map());

			await expect(
				service.deleteProjectPolicy(
					PROJECT_ID,
					{ [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 1 },
					'user-1',
				),
			).rejects.toThrow(ConflictError);

			await service.deleteProjectPolicy(
				PROJECT_ID,
				{ [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 0 },
				'user-1',
			);
			expect(scopeRepository.deleteScope).toHaveBeenCalledTimes(1);
			expect(scopeRepository.deleteScope).toHaveBeenCalledWith(nodeScope.id, ROOT);
		});

		it('locks both scopes, then deletes them and keeps their documents', async () => {
			arrangeBothKinds();

			await service.deleteProjectPolicy(
				PROJECT_ID,
				{ [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 2 },
				'user-1',
			);

			expect(scopeRepository.findScopeByKindAndProject.mock.calls).toEqual([
				[NODE_TYPES_KIND, PROJECT_ID, ROOT, true],
				[CREDENTIAL_TYPES_KIND, PROJECT_ID, ROOT, true],
			]);
			expect(scopeRepository.deleteScope).toHaveBeenCalledWith(nodeScope.id, ROOT);
			expect(scopeRepository.deleteScope).toHaveBeenCalledWith(credentialScope.id, ROOT);
			expect(policyRepository.deletePolicy).not.toHaveBeenCalled();
			expect(snapshot.refreshAfterWrite).toHaveBeenCalledTimes(1);
		});

		it('emits a scope event per deleted scope, with its attachments', async () => {
			arrangeBothKinds();

			await service.deleteProjectPolicy(
				PROJECT_ID,
				{ [NODE_TYPES_KIND]: 3, [CREDENTIAL_TYPES_KIND]: 2 },
				'user-1',
			);

			expect(eventService.emit).toHaveBeenCalledTimes(2);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-scope-deleted', {
				updatedBy: 'user-1',
				kind: NODE_TYPES_KIND,
				projectId: PROJECT_ID,
				scopeId: nodeScope.id,
				before: { defaultAction: 'allow', version: 3, attachments: [attachment(nodeDocument)] },
			});
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-scope-deleted', {
				updatedBy: 'user-1',
				kind: CREDENTIAL_TYPES_KIND,
				projectId: PROJECT_ID,
				scopeId: credentialScope.id,
				before: {
					defaultAction: 'allow',
					version: 2,
					attachments: [attachment(credentialDocument)],
				},
			});
		});
	});

	describe('getPolicyDocument', () => {
		it('scopes the lookup by kind, so an id alone cannot reach another kind', async () => {
			const policy = makePolicy();
			policyRepository.findByIdAndKind.mockResolvedValue(policy);

			await expect(service.getPolicyDocument(KIND, policy.id)).resolves.toBe(policy);

			expect(policyRepository.findByIdAndKind).toHaveBeenCalledWith(policy.id, KIND, ROOT);
		});

		it('returns null when the document belongs to another kind', async () => {
			policyRepository.findByIdAndKind.mockResolvedValue(null);

			await expect(service.getPolicyDocument(KIND, 'policy-1')).resolves.toBeNull();
		});
	});

	describe('replaceAttachments', () => {
		it('rejects a duplicate policyId before any repository call', async () => {
			await expect(
				service.replaceAttachments(
					KIND,
					'scope-1',
					[
						{ policyId: 'p1', priority: 0, isFloor: false },
						{ policyId: 'p1', priority: 1, isFloor: false },
					],
					1,
					'user-1',
				),
			).rejects.toThrow('Duplicate policyId');

			expect(scopeRepository.findScopeByIdAndKind).not.toHaveBeenCalled();
			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('rejects a duplicate (isFloor, priority) pair before any repository call', async () => {
			await expect(
				service.replaceAttachments(
					KIND,
					'scope-1',
					[
						{ policyId: 'p1', priority: 0, isFloor: false },
						{ policyId: 'p2', priority: 0, isFloor: false },
					],
					1,
					'user-1',
				),
			).rejects.toThrow('Duplicate (isFloor, priority)');

			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('throws NotFoundError when the scope does not exist', async () => {
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(null);

			await expect(
				service.replaceAttachments(
					KIND,
					'missing',
					[{ policyId: 'p1', priority: 0, isFloor: false }],
					1,
					'user-1',
				),
			).rejects.toThrow(NotFoundError);
		});

		it('throws NotFoundError when the scope belongs to another kind, even with no attachments to check', async () => {
			// A scope of another kind must read as "not found" here, the same way a foreign-kind
			// policy document does — an empty attachment list would otherwise sail past
			// `assertAttachableToScope`, which only compares an attached document's kind to the
			// scope's, and never learns the caller's own intended kind.
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(null);

			await expect(
				service.replaceAttachments(CREDENTIAL_TYPES_KIND, 'scope-1', [], 1, 'user-1'),
			).rejects.toThrow(NotFoundError);

			expect(scopeRepository.findScopeByIdAndKind).toHaveBeenCalledWith(
				'scope-1',
				CREDENTIAL_TYPES_KIND,
				ROOT,
				true,
			);
			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('throws ConflictError for a stale version and writes nothing', async () => {
			const scope = makeScope({ version: 2 });
			scopeRepository.findScopeByIdAndKind.mockResolvedValueOnce(scope);

			const write = service.replaceAttachments(KIND, scope.id, [], 1, 'user-1');
			await expect(write).rejects.toThrow(ConflictError);
			await expect(write).rejects.toThrow(
				'Policy scope has changed since it was last read (expected version 1, found 2)',
			);

			expect(scopeRepository.findScopeByIdAndKind).toHaveBeenCalledWith(scope.id, KIND, ROOT, true);
			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('replaces attachments with the current version, bumps the version, and emits once', async () => {
			const scope = makeScope({ version: 1 });
			scopeRepository.findScopeByIdAndKind.mockResolvedValueOnce(scope);
			scopeRepository.findScopeById.mockResolvedValueOnce(makeScope({ version: 2 }));
			attachmentRepository.listAttachmentsForScope
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([{ policyId: 'p1', rules: [RULE], priority: 0, isFloor: false }]);

			const result = await service.replaceAttachments(
				KIND,
				scope.id,
				[{ policyId: 'p1', priority: 0, isFloor: false }],
				scope.version,
				'user-1',
			);

			expect(scopeRepository.findScopeByIdAndKind).toHaveBeenCalledWith(scope.id, KIND, ROOT, true);
			expect(attachmentRepository.replaceAttachmentsForScope).toHaveBeenCalledWith(
				scope.id,
				[{ policyId: 'p1', priority: 0, isFloor: false }],
				ROOT,
			);
			expect(scopeRepository.bumpVersion).toHaveBeenCalledWith(scope.id, ROOT);
			expect(result.version).toBe(2);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-attachments-updated', {
				updatedBy: 'user-1',
				kind: KIND,
				projectId: null,
				scopeId: scope.id,
				before: { attachments: [], version: 1 },
				after: {
					attachments: [{ policyId: 'p1', rules: [RULE], priority: 0, isFloor: false }],
					version: 2,
				},
			});
		});

		it('falls back to computing the version when the re-read finds no row', async () => {
			const scope = makeScope({ version: 1 });
			scopeRepository.findScopeByIdAndKind.mockResolvedValueOnce(scope);
			scopeRepository.findScopeById.mockResolvedValueOnce(null);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);

			const result = await service.replaceAttachments(
				KIND,
				scope.id,
				[{ policyId: 'p1', priority: 0, isFloor: false }],
				scope.version,
				'user-1',
			);

			expect(result.version).toBe(2);
		});

		it.each([
			[KIND, null],
			[KIND, 'project-1'],
			[CREDENTIAL_TYPES_KIND, null],
			[CREDENTIAL_TYPES_KIND, 'project-1'],
		])('returns %s attachments for project %s in evaluation order', async (kind, projectId) => {
			const scope = makeScope({ kind, projectId, version: 1 });
			const stored: PolicyAttachment[] = [
				{ policyId: 'normal-late', rules: [RULE], priority: 10, isFloor: false },
				{ policyId: 'floor-late', rules: [], priority: 20, isFloor: true },
				{ policyId: 'normal-early', rules: [], priority: -5, isFloor: false },
				{ policyId: 'floor-early', rules: [RULE], priority: 0, isFloor: true },
			];
			scopeRepository.findScopeByIdAndKind.mockResolvedValueOnce(scope);
			scopeRepository.findScopeById.mockResolvedValueOnce(
				makeScope({ kind, projectId, version: 2 }),
			);
			policyRepository.findManyByIds.mockResolvedValue([]);
			attachmentRepository.listAttachmentsForScope
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce(stored);

			const result = await service.replaceAttachments(
				kind,
				scope.id,
				stored.map(({ policyId, priority, isFloor }) => ({ policyId, priority, isFloor })),
				scope.version,
				'user-1',
			);

			expect(result).toEqual({
				attachments: [stored[3], stored[1], stored[2], stored[0]],
				version: 2,
			});
		});

		it('rejects attaching a document with a delegate rule to a project scope, and writes nothing', async () => {
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(makeScope({ projectId: 'project-1' }));
			policyRepository.findManyByIds.mockResolvedValue([
				makePolicy({ id: 'p1', rules: [RULE] }),
				makePolicy({ id: 'p2', rules: [DELEGATE_RULE] }),
			]);

			await expect(
				service.replaceAttachments(
					KIND,
					'scope-1',
					[
						{ policyId: 'p1', priority: 0, isFloor: false },
						{ policyId: 'p2', priority: 1, isFloor: false },
					],
					1,
					'user-1',
				),
			).rejects.toThrow(DELEGATE_RULE_AT_PROJECT_SCOPE);

			// Locked read: the check must hold against a concurrent document edit.
			expect(policyRepository.findManyByIds).toHaveBeenCalledWith(['p1', 'p2'], ROOT, true);
			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('does not inspect the documents when attaching to instance scope', async () => {
			scopeRepository.findScopeByIdAndKind.mockResolvedValue(makeScope({ projectId: null }));
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);

			await service.replaceAttachments(
				KIND,
				'scope-1',
				[{ policyId: 'p-delegating', priority: 0, isFloor: false }],
				1,
				'user-1',
			);

			expect(policyRepository.findManyByIds).not.toHaveBeenCalled();
			expect(attachmentRepository.replaceAttachmentsForScope).toHaveBeenCalled();
		});
	});

	describe('setEffectivePolicy', () => {
		beforeEach(() => {
			// By default a scope's document is attached to that scope alone.
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
		});

		it('rejects a personal project before opening a transaction', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([{ id: 'project-1', type: 'personal' }]);

			await expect(
				service.setEffectivePolicy(
					KIND,
					'project-1',
					{ rules: [RULE], defaultAction: 'deny' },
					0,
					'user-1',
				),
			).rejects.toThrow(PERSONAL_PROJECT_POLICY);
			expect(projectRepository.findTypesByIds).toHaveBeenCalledWith(['project-1']);
			expect(transactionRunner.run).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws ProjectNotFoundError for an unknown project, before opening a transaction', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([]);

			await expect(
				service.setEffectivePolicy(
					KIND,
					'missing-project',
					{ rules: [RULE], defaultAction: 'deny' },
					0,
					'user-1',
				),
			).rejects.toThrow(ProjectNotFoundError);
			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('does not look up a project at instance scope', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ version: 2 }));

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [RULE], defaultAction: 'deny' },
					1,
					'user-1',
				),
			).rejects.toThrow(ConflictError);
			expect(projectRepository.findTypesByIds).not.toHaveBeenCalled();
		});

		it('rejects a package rule on the credential-only prefix, before opening a transaction', async () => {
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-creds-base' },
			};

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [rule], defaultAction: 'allow' },
					0,
					'user-1',
				),
			).rejects.toThrow('Package rule names "n8n-creds-base"');
			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('rejects a node type rule naming a credential-only node, before opening a transaction', async () => {
			const rule: PolicyRule = {
				id: 'r1',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-creds-base.virusTotalApi' },
			};

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [rule], defaultAction: 'allow' },
					0,
					'user-1',
				),
			).rejects.toThrow('Node type rule names the credential-only node');
			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('throws ConflictError when the scope has several attached documents, and writes nothing', async () => {
			const scope = makeScope({ projectId: 'project-1', defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
				{ policyId: 'policy-2', rules: [], priority: 1, isFloor: false },
			]);

			await expect(
				service.setEffectivePolicy(
					KIND,
					'project-1',
					{ rules: [RULE], defaultAction: 'deny' },
					1,
					'user-2',
				),
			).rejects.toThrow(ConflictError);

			expect(scopeRepository.updateDefaultAction).not.toHaveBeenCalled();
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws ConflictError when the attached document is shared with another scope, and writes nothing', async () => {
			const scope = makeScope({ projectId: 'project-1', defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
			]);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([
				scope.id,
				'instance-scope',
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [] }));

			await expect(
				service.setEffectivePolicy(
					KIND,
					'project-1',
					{ rules: [RULE], defaultAction: 'deny' },
					1,
					'user-2',
				),
			).rejects.toThrow(ConflictError);

			expect(attachmentRepository.listScopeIdsAttachedToPolicy).toHaveBeenCalledWith(
				'policy-1',
				ROOT,
			);
			expect(scopeRepository.updateDefaultAction).not.toHaveBeenCalled();
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('locks the existing document before checking which scopes use it', async () => {
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [], version: 1 }));
			policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [RULE], version: 2 }));
			scopeRepository.findScopeById.mockResolvedValue(makeScope({ version: 2 }));

			await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [RULE], defaultAction: 'allow' },
				1,
				'user-2',
			);

			expect(policyRepository.findByIdAndKind).toHaveBeenCalledWith('policy-1', KIND, ROOT, true);
			expect(policyRepository.findByIdAndKind.mock.invocationCallOrder[0]).toBeLessThan(
				attachmentRepository.listScopeIdsAttachedToPolicy.mock.invocationCallOrder[0],
			);
			expect(scopeRepository.bumpVersion).toHaveBeenCalledWith(scope.id, ROOT);
		});

		it('rejects a delegate defaultAction at project scope before opening a transaction', async () => {
			await expect(
				service.setEffectivePolicy(
					KIND,
					'project-1',
					{ rules: [], defaultAction: 'delegate' },
					0,
					'user-1',
				),
			).rejects.toThrow('defaultAction cannot be "delegate" at project scope');

			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('rejects a delegate rule action at project scope before opening a transaction', async () => {
			const delegateRule: PolicyRule = {
				id: 'r1',
				action: 'delegate',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			};

			await expect(
				service.setEffectivePolicy(
					KIND,
					'project-1',
					{ rules: [delegateRule], defaultAction: 'allow' },
					0,
					'user-1',
				),
			).rejects.toThrow('A rule cannot use action "delegate" at project scope');

			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('still allows delegate at instance scope', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ defaultAction: 'delegate', version: 1 }),
				created: true,
			});
			policyRepository.createPolicy.mockResolvedValue(makePolicy({ rules: [], version: 1 }));
			scopeRepository.findScopeById.mockResolvedValue(
				makeScope({ defaultAction: 'delegate', version: 1 }),
			);

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [], defaultAction: 'delegate' },
					0,
					'user-1',
				),
			).resolves.not.toThrow();
		});

		it('throws ConflictError on a stale version and writes nothing', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ version: 2 }));

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [RULE], defaultAction: 'deny' },
					1,
					'user-1',
				),
			).rejects.toThrow(ConflictError);

			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(
				KIND,
				null,
				ROOT,
				true,
			);
			expect(scopeRepository.createScopeIfAbsent).not.toHaveBeenCalled();
			expect(policyRepository.createPolicy).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws ConflictError when a racing first write created the scope first', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ version: 2 }),
				created: false,
			});

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [RULE], defaultAction: 'deny' },
					0,
					'user-1',
				),
			).rejects.toThrow(ConflictError);

			expect(policyRepository.createPolicy).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('creates the scope and its first document on first write', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			const createdScope = makeScope({ defaultAction: 'deny', version: 1 });
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: createdScope,
				created: true,
			});
			const createdPolicy = makePolicy({ rules: [RULE], version: 1 });
			policyRepository.createPolicy.mockResolvedValue(createdPolicy);
			scopeRepository.findScopeById.mockResolvedValue(
				makeScope({ defaultAction: 'deny', version: 1 }),
			);

			const result = await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [RULE], defaultAction: 'deny' },
				0,
				'user-1',
			);

			expect(result.version).toBe(1);
			expect(result.rules).toEqual([RULE]);
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(attachmentRepository.replaceAttachmentsForScope).toHaveBeenCalledWith(
				createdScope.id,
				[{ policyId: createdPolicy.id, priority: 0, isFloor: false }],
				ROOT,
			);
			expect(eventService.emit).toHaveBeenCalledTimes(3);
			expect(eventService.emit).toHaveBeenCalledWith(
				'node-type-policy-scope-updated',
				expect.objectContaining({ before: null }),
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'node-type-policy-document-created',
				expect.objectContaining({ policyId: createdPolicy.id, origin: 'composed-save' }),
			);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-saved', {
				updatedBy: 'user-1',
				kind: KIND,
				projectId: null,
				scopeId: createdScope.id,
				before: null,
				after: { defaultAction: 'deny', version: 1 },
				rulesBefore: null,
				rulesAfter: [RULE],
				shadowWarningCount: 0,
				notLoadedWarningCount: 0,
				blockedByInstanceWarningCount: 0,
			});
		});

		it('updates the existing scope and document, emitting both facets', async () => {
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			const existingPolicy = makePolicy({ rules: [], version: 1 });
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: existingPolicy.id, rules: [], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(existingPolicy);
			const updatedPolicy = makePolicy({ rules: [RULE], version: 2 });
			policyRepository.updateRules.mockResolvedValue(updatedPolicy);
			scopeRepository.findScopeById.mockResolvedValue(
				makeScope({ defaultAction: 'deny', version: 2 }),
			);

			await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [RULE], defaultAction: 'deny' },
				1,
				'user-2',
			);

			expect(scopeRepository.updateDefaultAction).toHaveBeenCalledWith(
				scope.id,
				'deny',
				'user-2',
				ROOT,
			);
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledTimes(3);
			expect(eventService.emit).toHaveBeenCalledWith(
				'node-type-policy-document-updated',
				expect.objectContaining({
					origin: 'composed-save',
					before: { rules: [], version: 1 },
					after: { rules: [RULE], version: 2 },
				}),
			);
			expect(eventService.emit).toHaveBeenCalledWith('node-type-policy-saved', {
				updatedBy: 'user-2',
				kind: KIND,
				projectId: null,
				scopeId: scope.id,
				before: { defaultAction: 'allow', version: 1 },
				after: { defaultAction: 'deny', version: 2 },
				rulesBefore: [],
				rulesAfter: [RULE],
				shadowWarningCount: 0,
				notLoadedWarningCount: 0,
				blockedByInstanceWarningCount: 0,
			});
		});

		it('saves a rule for an uninstalled package, returns its warning and counts it apart', async () => {
			const missingPackage: PolicyRule = {
				id: 'r-missing',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-mcp' },
			};
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			const existingPolicy = makePolicy({ rules: [missingPackage], version: 1 });
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: existingPolicy.id, rules: [missingPackage], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(existingPolicy);
			policyRepository.updateRules.mockResolvedValue(
				makePolicy({ rules: [missingPackage, RULE, RULE_2], version: 2 }),
			);
			scopeRepository.findScopeById.mockResolvedValue(makeScope({ version: 2 }));

			const result = await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [missingPackage, RULE, RULE_2], defaultAction: 'allow' },
				1,
				'user-2',
			);

			expect(result.warnings).toEqual([
				{ kind: 'notLoaded', ruleId: 'r-missing' },
				{ kind: 'shadowed', ruleId: 'r2', shadowedByRuleId: 'r1' },
			]);
			expect(eventService.emit).toHaveBeenCalledWith(
				'node-type-policy-saved',
				expect.objectContaining({
					shadowWarningCount: 1,
					notLoadedWarningCount: 1,
					blockedByInstanceWarningCount: 0,
				}),
			);
		});

		it('throws NotFoundError when the document update unexpectedly finds no row', async () => {
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [], version: 1 }));
			policyRepository.updateRules.mockResolvedValue(null);

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [RULE], defaultAction: 'allow' },
					1,
					'user-2',
				),
			).rejects.toThrow(NotFoundError);
		});

		it('refuses to edit the attached document when it belongs to another kind', async () => {
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
			]);
			// The id resolves, but only under the other kind — what the scoped read filters out.
			policyRepository.findByIdAndKind.mockImplementation(async (_id, kind) =>
				kind === KIND ? null : makePolicy({ kind: 'other-kind' }),
			);

			await expect(
				service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [RULE], defaultAction: 'allow' },
					1,
					'user-2',
				),
			).rejects.toThrow(NotFoundError);

			expect(policyRepository.findByIdAndKind).toHaveBeenCalledWith('policy-1', KIND, ROOT, true);
			expect(policyRepository.updateRules).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('falls back to computing the scope-after when the final read finds no row', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ defaultAction: 'deny', version: 1 }),
				created: true,
			});
			policyRepository.createPolicy.mockResolvedValue(makePolicy({ rules: [RULE], version: 1 }));
			scopeRepository.findScopeById.mockResolvedValue(null);

			const result = await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [RULE], defaultAction: 'deny' },
				0,
				'user-1',
			);

			expect(result.defaultAction).toBe('deny');
			expect(result.version).toBe(1);
		});

		it('moves the version once when neither the rules nor the default action change', async () => {
			const scope = makeScope({ defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(scope);
			const existingPolicy = makePolicy({ rules: [RULE], version: 1 });
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: existingPolicy.id, rules: [RULE], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(existingPolicy);
			policyRepository.updateRules.mockResolvedValue(existingPolicy);
			scopeRepository.findScopeById.mockResolvedValue(
				makeScope({ defaultAction: 'allow', version: 2 }),
			);

			await service.setEffectivePolicy(
				KIND,
				null,
				{ rules: [RULE], defaultAction: 'allow' },
				1,
				'user-2',
			);

			expect(scopeRepository.updateDefaultAction).not.toHaveBeenCalled();
			expect(scopeRepository.bumpVersion).toHaveBeenCalledTimes(1);
		});
	});

	describe('blockedByInstance warnings', () => {
		const instanceScope = makeScope({ id: 'scope-instance', defaultAction: 'deny', version: 4 });
		const projectScope = makeScope({
			id: 'scope-project',
			projectId: PROJECT_ID,
			defaultAction: 'allow',
			version: 1,
		});
		const allowSlack: PolicyRule = {
			id: 'r-allow',
			action: 'allow',
			selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
		};
		const allowSlackAgain: PolicyRule = { ...allowSlack, id: 'r-again' };
		const allowMissingPackage: PolicyRule = {
			id: 'r-missing',
			action: 'allow',
			selector: { kind: 'package', value: 'n8n-nodes-mcp' },
		};
		const fixtureRules = [allowSlack, allowSlackAgain, allowMissingPackage];
		const fixtureWarnings = [
			{ kind: 'blockedByInstance', ruleId: 'r-allow' },
			{ kind: 'shadowed', ruleId: 'r-again', shadowedByRuleId: 'r-allow' },
			{ kind: 'notLoaded', ruleId: 'r-missing' },
		];

		/** The instance denies by default; the project has `projectRules` stored, or no scope at all. */
		function arrange(projectRules: readonly PolicyRule[] | null, instanceDefault = 'deny') {
			const instance = makeScope({ ...instanceScope, defaultAction: instanceDefault as 'deny' });
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instance : projectRules ? projectScope : null,
			);
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) =>
				scopeId === projectScope.id && projectRules
					? [{ policyId: 'policy-project', rules: projectRules, priority: 0, isFloor: false }]
					: [],
			);
		}

		it('warns about a project allow of a tool variant when the instance denies its base node', async () => {
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName: name.replace(/Tool$/, ''),
				isSyntheticTool: name.endsWith('Tool'),
			}));
			const allowGmailTool: PolicyRule = {
				id: 'r-tool',
				action: 'allow',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmailTool' },
			};
			const denyGmail: PolicyRule = {
				id: 'r-deny-gmail',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmail' },
			};
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? makeScope({ defaultAction: 'allow' }) : projectScope,
			);
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) => [
				{
					policyId: 'p',
					rules: scopeId === projectScope.id ? [allowGmailTool] : [denyGmail],
					priority: 0,
					isFloor: false,
				},
			]);

			const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

			expect(read.warnings).toContainEqual({ kind: 'blockedByInstance', ruleId: 'r-tool' });
		});

		it('does not warn about a project allow of a base node when the instance delegates its tool variant', async () => {
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName: name.replace(/Tool$/, ''),
				isSyntheticTool: name.endsWith('Tool'),
			}));
			const delegateSlackTool: PolicyRule = {
				id: 'r-delegate-tool',
				action: 'delegate',
				selector: { kind: 'name', value: 'n8n-nodes-base.slackTool' },
			};
			const denySlack: PolicyRule = {
				id: 'r-deny-slack',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			};
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? makeScope({ defaultAction: 'allow' }) : projectScope,
			);
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) => [
				{
					policyId: 'p',
					rules: scopeId === projectScope.id ? [allowSlack] : [delegateSlackTool, denySlack],
					priority: 0,
					isFloor: false,
				},
			]);

			const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

			expect(read.warnings).toEqual([]);
		});

		describe('getEffectivePolicyWithWarnings', () => {
			it('returns the same warnings as the project save', async () => {
				arrange(null);
				scopeRepository.createScopeIfAbsent.mockResolvedValue({
					scope: projectScope,
					created: true,
				});
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ rules: fixtureRules, version: 1 }),
				);
				scopeRepository.findScopeById.mockResolvedValue(projectScope);
				const saved = await service.setEffectivePolicy(
					KIND,
					PROJECT_ID,
					{ rules: fixtureRules, defaultAction: 'allow' },
					0,
					'user-1',
				);

				arrange(fixtureRules);
				const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(saved.warnings).toEqual(fixtureWarnings);
				expect(read.warnings).toEqual(fixtureWarnings);
				expect(read.rules).toEqual(fixtureRules);
			});

			it('returns no warnings for a project with no stored policy', async () => {
				arrange(null);

				const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(read.warnings).toEqual([]);
				expect(read.version).toBe(0);
			});

			it('reads the instance policy only for a project scope', async () => {
				arrange(null);
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(
					makeScope({ defaultAction: 'deny' }),
				);
				attachmentRepository.listAttachmentsForScope.mockResolvedValue([
					{ policyId: 'p', rules: [allowSlack], priority: 0, isFloor: false },
				]);

				const read = await service.getEffectivePolicyWithWarnings(KIND, null);

				expect(read.warnings).toEqual([]);
				// Only the read of the instance scope itself, no second read for the lint.
				expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledTimes(1);
			});

			it('skips the instance read when the project has only deny rules', async () => {
				arrange([RULE]);

				const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(read.warnings).toEqual([]);
				expect(scopeRepository.findScopeByKindAndProject).not.toHaveBeenCalledWith(
					KIND,
					null,
					expect.anything(),
				);
			});

			it('returns stored rules that fail validation, with warnings, and writes nothing', async () => {
				const credentialOnly: PolicyRule = {
					id: 'r-bad',
					action: 'allow',
					selector: { kind: 'package', value: 'n8n-creds-base' },
				};
				arrange([credentialOnly]);

				const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(read.rules).toEqual([credentialOnly]);
				expect(read.warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r-bad' }]);
				expect(transactionRunner.run).not.toHaveBeenCalled();
				expect(policyRepository.updateRules).not.toHaveBeenCalled();
			});

			it('shows a change to the instance policy on the next read', async () => {
				arrange(fixtureRules);
				const before = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				arrange(fixtureRules, 'allow');
				const after = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(before.warnings).toContainEqual({ kind: 'blockedByInstance', ruleId: 'r-allow' });
				expect(after.warnings).not.toContainEqual({ kind: 'blockedByInstance', ruleId: 'r-allow' });
			});

			it('lints the rules of every attached document in evaluation order', async () => {
				arrange(null);
				scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
					projectId === null ? makeScope({ defaultAction: 'deny' }) : projectScope,
				);
				const denySlack: PolicyRule = { ...RULE, id: 'r-deny' };
				attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) =>
					scopeId === projectScope.id
						? [
								{ policyId: 'late', rules: [allowSlack], priority: 1, isFloor: false },
								{ policyId: 'early', rules: [denySlack], priority: 0, isFloor: false },
							]
						: [],
				);

				const read = await service.getEffectivePolicyWithWarnings(KIND, PROJECT_ID);

				expect(read.warnings).toEqual([
					{ kind: 'shadowed', ruleId: 'r-allow', shadowedByRuleId: 'r-deny' },
				]);
			});
		});

		describe('setEffectivePolicy', () => {
			beforeEach(() => {
				attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([projectScope.id]);
			});

			it('warns about a project allow that the instance denies', async () => {
				arrange(null);
				scopeRepository.createScopeIfAbsent.mockResolvedValue({
					scope: projectScope,
					created: true,
				});
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ rules: [allowSlack], version: 1 }),
				);
				scopeRepository.findScopeById.mockResolvedValue(projectScope);

				const result = await service.setEffectivePolicy(
					KIND,
					PROJECT_ID,
					{ rules: [allowSlack], defaultAction: 'allow' },
					0,
					'user-1',
				);

				expect(result.warnings).toEqual([{ kind: 'blockedByInstance', ruleId: 'r-allow' }]);
				expect(eventService.emit).toHaveBeenCalledWith(
					'node-type-policy-saved',
					expect.objectContaining({
						projectId: PROJECT_ID,
						shadowWarningCount: 0,
						notLoadedWarningCount: 0,
						blockedByInstanceWarningCount: 1,
					}),
				);
			});

			it('never warns at instance scope', async () => {
				arrange(null);
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
				scopeRepository.createScopeIfAbsent.mockResolvedValue({
					scope: makeScope({ defaultAction: 'deny', version: 1 }),
					created: true,
				});
				policyRepository.createPolicy.mockResolvedValue(
					makePolicy({ rules: [allowSlack], version: 1 }),
				);
				scopeRepository.findScopeById.mockResolvedValue(makeScope({ defaultAction: 'deny' }));

				const result = await service.setEffectivePolicy(
					KIND,
					null,
					{ rules: [allowSlack], defaultAction: 'deny' },
					0,
					'user-1',
				);

				expect(result.warnings).toEqual([]);
			});

			it('rejects malformed rules before it checks the project type', async () => {
				projectRepository.findTypesByIds.mockResolvedValue([{ id: PROJECT_ID, type: 'personal' }]);
				const credentialOnly: PolicyRule = {
					id: 'r-bad',
					action: 'allow',
					selector: { kind: 'package', value: 'n8n-creds-base' },
				};

				await expect(
					service.setEffectivePolicy(
						KIND,
						PROJECT_ID,
						{ rules: [credentialOnly], defaultAction: 'allow' },
						0,
						'user-1',
					),
				).rejects.toThrow('Package rule names "n8n-creds-base"');
			});
		});

		describe('setTypeAccess', () => {
			it('returns the warning when the change leaves the rules as they are', async () => {
				arrange([allowSlack]);

				const result = await service.setTypeAccess(KIND, PROJECT_ID, [], 1, 'user-1');

				expect(result.warnings).toEqual([{ kind: 'blockedByInstance', ruleId: 'r-allow' }]);
				expect(transactionRunner.run).not.toHaveBeenCalled();
			});

			it('keeps the warning on an untouched blocked rule when the change edits the rules', async () => {
				arrange([allowSlack]);
				scopeRepository.createScopeIfAbsent.mockResolvedValue({
					scope: projectScope,
					created: false,
				});
				scopeRepository.findScopeById.mockResolvedValue(projectScope);
				policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [allowSlack] }));
				policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [allowSlack] }));
				attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([projectScope.id]);

				const result = await service.setTypeAccess(
					KIND,
					PROJECT_ID,
					[{ type: 'n8n-nodes-base.github', access: 'allow' }],
					1,
					'user-1',
				);

				expect(result.warnings).toContainEqual({ kind: 'blockedByInstance', ruleId: 'r-allow' });
			});

			it('places no project rule for an allow that the instance already gives', async () => {
				arrange([], 'allow');

				const result = await service.setTypeAccess(
					KIND,
					PROJECT_ID,
					[{ type: 'n8n-nodes-base.github', access: 'allow' }],
					1,
					'user-1',
				);

				expect(result.rules).toEqual([]);
				expect(transactionRunner.run).not.toHaveBeenCalled();
			});

			it('places a project allow rule for a type that the instance leaves to projects', async () => {
				arrange([], 'delegate');
				scopeRepository.createScopeIfAbsent.mockResolvedValue({
					scope: projectScope,
					created: false,
				});
				scopeRepository.findScopeById.mockResolvedValue(projectScope);
				policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ rules: [] }));
				policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [] }));
				attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([projectScope.id]);

				await service.setTypeAccess(
					KIND,
					PROJECT_ID,
					[{ type: 'n8n-nodes-base.github', access: 'allow' }],
					1,
					'user-1',
				);

				expect(policyRepository.updateRules).toHaveBeenCalledWith(
					expect.any(String),
					[
						expect.objectContaining({
							action: 'allow',
							selector: { kind: 'name', value: 'n8n-nodes-base.github' },
						}),
					],
					'user-1',
					expect.anything(),
				);
			});
		});

		describe('policy document writes', () => {
			it('never carry the warning, since a document has no project', async () => {
				arrange(null);
				policyRepository.createPolicy.mockResolvedValue(makePolicy({ rules: [allowSlack] }));

				const result = await service.createPolicyDocument(KIND, [allowSlack], 'user-1');

				expect(result.warnings).toEqual([]);
				expect(scopeRepository.findScopeByKindAndProject).not.toHaveBeenCalled();
			});
		});
	});

	describe('createProjectPolicy', () => {
		const emitted = (name: string) =>
			eventService.emit.mock.calls
				.filter(([event]) => event === name)
				.map(([, payload]) => payload);

		beforeEach(() => {
			arrangeTeamProject();
		});

		it('creates an empty allow scope of both kinds in one transaction', async () => {
			arrangeProjectScopes(BOTH_KINDS);

			await service.createProjectPolicy(PROJECT_ID, 'user-1');

			expect(transactionRunner.run).toHaveBeenCalledTimes(1);
			expect(scopeRepository.createScopeIfAbsent.mock.calls).toEqual(
				BOTH_KINDS.map((kind) => [
					{ kind, projectId: PROJECT_ID, defaultAction: 'allow', updatedBy: 'user-1' },
					ROOT,
				]),
			);
			expect(policyRepository.createPolicy).not.toHaveBeenCalled();
			expect(attachmentRepository.replaceAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('emits an audit event and a saved event for each created kind', async () => {
			arrangeProjectScopes(BOTH_KINDS);

			await service.createProjectPolicy(PROJECT_ID, 'user-1');

			const scope = (kind: string) => ({
				updatedBy: 'user-1',
				kind,
				projectId: PROJECT_ID,
				scopeId: `scope-${kind}`,
				before: null,
				after: { defaultAction: 'allow', version: 1 },
			});
			expect(emitted('node-type-policy-scope-updated')).toEqual(
				BOTH_KINDS.map((kind) => ({ ...scope(kind), loginId: undefined })),
			);
			expect(emitted('node-type-policy-saved')).toEqual(
				BOTH_KINDS.map((kind) => ({
					...scope(kind),
					rulesBefore: null,
					rulesAfter: [],
					shadowWarningCount: 0,
					notLoadedWarningCount: 0,
					blockedByInstanceWarningCount: 0,
					origin: 'add-project-policy',
				})),
			);
		});

		it.each(BOTH_KINDS)('creates only the missing kind when %s is missing', async (missing) => {
			arrangeProjectScopes([missing]);

			await service.createProjectPolicy(PROJECT_ID, 'user-1');

			for (const event of ['node-type-policy-scope-updated', 'node-type-policy-saved']) {
				expect(emitted(event)).toEqual([expect.objectContaining({ kind: missing })]);
			}
		});

		it('throws a conflict when the project has a policy of both kinds', async () => {
			arrangeProjectScopes([]);

			await expect(service.createProjectPolicy(PROJECT_ID, 'user-1')).rejects.toThrow(
				ConflictError,
			);

			expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('throws not found for an unknown project', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([]);

			await expect(service.createProjectPolicy(PROJECT_ID, 'user-1')).rejects.toThrow(
				NotFoundError,
			);

			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('rejects a personal project', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([{ id: PROJECT_ID, type: 'personal' }]);

			await expect(service.createProjectPolicy(PROJECT_ID, 'user-1')).rejects.toThrow(
				BadRequestError,
			);

			expect(transactionRunner.run).not.toHaveBeenCalled();
		});

		it('refreshes nothing and emits nothing when the second write fails', async () => {
			scopeRepository.createScopeIfAbsent
				.mockResolvedValueOnce({ scope: projectScopeOf(NODE_TYPES_KIND), created: true })
				.mockRejectedValueOnce(new Error('second write failed'));

			await expect(service.createProjectPolicy(PROJECT_ID, 'user-1')).rejects.toThrow(
				'second write failed',
			);

			expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('login id on the audit events', () => {
		type Case = {
			write: string;
			events: string[];
			act: (ctx?: OperationContext) => Promise<unknown>;
		};

		const serviceAccountCtx: OperationContext = {
			security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
		};

		const arrangeFirstEffectiveWrite = () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
			scopeRepository.createScopeIfAbsent.mockResolvedValue({
				scope: makeScope({ version: 1 }),
				created: true,
			});
			policyRepository.createPolicy.mockResolvedValue(makePolicy());
			scopeRepository.findScopeById.mockResolvedValue(makeScope({ version: 1 }));
		};

		const arrangeExistingEffectiveWrite = () => {
			const existingPolicy = makePolicy({ rules: [], version: 1 });
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ version: 1 }));
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: existingPolicy.id, rules: [], priority: 0, isFloor: false },
			]);
			policyRepository.findByIdAndKind.mockResolvedValue(existingPolicy);
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
			policyRepository.updateRules.mockResolvedValue(makePolicy({ rules: [RULE], version: 2 }));
			scopeRepository.findScopeById.mockResolvedValue(makeScope({ version: 2 }));
		};

		const cases: Case[] = [
			{
				write: 'createPolicyDocument',
				events: ['node-type-policy-document-created'],
				act: async (ctx) => {
					policyRepository.createPolicy.mockResolvedValue(makePolicy());
					return await service.createPolicyDocument(KIND, [RULE], 'user-1', ctx);
				},
			},
			{
				write: 'updatePolicyDocument',
				events: ['node-type-policy-document-updated'],
				act: async (ctx) => {
					policyRepository.findByIdAndKind.mockResolvedValue(makePolicy({ version: 1 }));
					policyRepository.updateRules.mockResolvedValue(makePolicy({ version: 2 }));
					attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([]);
					scopeRepository.lockScopesByIds.mockResolvedValue([]);
					return await service.updatePolicyDocument(KIND, 'policy-1', [RULE], 1, 'user-1', ctx);
				},
			},
			{
				write: 'deletePolicyDocument',
				events: ['node-type-policy-document-deleted'],
				act: async (ctx) => {
					policyRepository.findByIdAndKind.mockResolvedValue(makePolicy());
					attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([]);
					return await service.deletePolicyDocument(KIND, 'policy-1', 'user-1', ctx);
				},
			},
			{
				write: 'deleteProjectPolicy',
				events: ['node-type-policy-scope-deleted'],
				act: async (ctx) => {
					scopeRepository.findScopeByKindAndProject.mockImplementation(async (kind) =>
						kind === NODE_TYPES_KIND ? makeScope({ projectId: 'project-1', version: 1 }) : null,
					);
					attachmentRepository.listAttachmentsForScopes.mockResolvedValue(
						new Map([
							['scope-1', [{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false }]],
						]),
					);
					return await service.deleteProjectPolicy(
						'project-1',
						{ [NODE_TYPES_KIND]: 1, [CREDENTIAL_TYPES_KIND]: 0 },
						'user-1',
						ctx,
					);
				},
			},
			{
				write: 'replaceAttachments',
				events: ['node-type-policy-attachments-updated'],
				act: async (ctx) => {
					scopeRepository.findScopeByIdAndKind.mockResolvedValue(makeScope({ version: 1 }));
					scopeRepository.findScopeById.mockResolvedValue(makeScope({ version: 2 }));
					attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);
					return await service.replaceAttachments(KIND, 'scope-1', [], 1, 'user-1', ctx);
				},
			},
			{
				write: 'setEffectivePolicy on first write',
				events: ['node-type-policy-scope-updated', 'node-type-policy-document-created'],
				act: async (ctx) => {
					arrangeFirstEffectiveWrite();
					return await service.setEffectivePolicy(
						KIND,
						null,
						{ rules: [RULE], defaultAction: 'allow' },
						0,
						'user-1',
						ctx,
					);
				},
			},
			{
				write: 'createProjectPolicy',
				events: ['node-type-policy-scope-updated'],
				act: async (ctx) => {
					arrangeTeamProject();
					arrangeProjectScopes([NODE_TYPES_KIND]);
					return await service.createProjectPolicy(PROJECT_ID, 'user-1', ctx);
				},
			},
			{
				write: 'setEffectivePolicy on an existing scope',
				events: ['node-type-policy-scope-updated', 'node-type-policy-document-updated'],
				act: async (ctx) => {
					arrangeExistingEffectiveWrite();
					return await service.setEffectivePolicy(
						KIND,
						null,
						{ rules: [RULE], defaultAction: 'allow' },
						1,
						'user-1',
						ctx,
					);
				},
			},
		];

		const payloadsOf = (events: string[]) =>
			events.map((event) => eventService.emit.mock.calls.find(([name]) => name === event)?.[1]);

		it.each(cases)(
			'$write passes the login id of the operation context to $events',
			async ({ act, events }) => {
				await act(serviceAccountCtx);

				for (const payload of payloadsOf(events)) {
					expect(payload).toMatchObject({ loginId: 'login-1' });
				}
			},
		);

		it.each(cases)(
			'$write emits no login id without an operation context',
			async ({ act, events }) => {
				await act();

				for (const payload of payloadsOf(events)) {
					expect(payload).toBeDefined();
					expect(payload).toMatchObject({ loginId: undefined });
				}
			},
		);
	});

	describe('getInstanceAccess', () => {
		const SLACK = 'n8n-nodes-base.slack';
		const NOTION = 'n8n-nodes-base.notion';
		const GMAIL = 'n8n-nodes-base.gmail';

		function givenInstanceRules(
			rules: PolicyRule[],
			scope: Partial<TypeAvailabilityPolicyScope> = {},
		) {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(
				makeScope({ projectId: null, ...scope }),
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'p1', rules, priority: 0, isFloor: false },
			]);
		}

		it('reports the instance verdict, the matched rule and the version for every type', async () => {
			givenInstanceRules(
				[
					{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } },
					{ id: 'delegate-notion', action: 'delegate', selector: { kind: 'name', value: NOTION } },
				],
				{ version: 7 },
			);

			const result = await service.getInstanceAccess(KIND, [SLACK, NOTION, GMAIL]);

			expect(result).toEqual({
				scopeId: 'scope-1',
				version: 7,
				defaultAction: 'allow',
				types: [
					{ name: SLACK, access: 'deny', matchedRuleId: 'deny-slack' },
					{ name: NOTION, access: 'delegate', matchedRuleId: 'delegate-notion' },
					{ name: GMAIL, access: 'allow', matchedRuleId: null },
				],
			});
		});

		it('evaluates a node type that is not installed by its name and its package', async () => {
			const BROWSERLESS = 'n8n-nodes-browserless.browserless';
			const TAVILY = 'n8n-nodes-tavily.tavily';
			givenInstanceRules([
				{ id: 'deny-browserless', action: 'deny', selector: { kind: 'name', value: BROWSERLESS } },
				{
					id: 'delegate-tavily',
					action: 'delegate',
					selector: { kind: 'package', value: 'n8n-nodes-tavily' },
				},
			]);

			const result = await service.getInstanceAccess(KIND, [BROWSERLESS, TAVILY]);

			expect(result.types).toEqual([
				{ name: BROWSERLESS, access: 'deny', matchedRuleId: 'deny-browserless' },
				{ name: TAVILY, access: 'delegate', matchedRuleId: 'delegate-tavily' },
			]);
		});

		it('reports the default action with no rule when the scope is unconfigured', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);

			const result = await service.getInstanceAccess(KIND, [SLACK]);

			expect(result).toEqual({
				scopeId: null,
				version: 0,
				defaultAction: 'allow',
				types: [{ name: SLACK, access: 'allow', matchedRuleId: null }],
			});
		});

		it('reports a deny default action for a type that no rule names', async () => {
			givenInstanceRules([], { defaultAction: 'deny' });

			const result = await service.getInstanceAccess(KIND, [GMAIL]);

			expect(result.types).toEqual([{ name: GMAIL, access: 'deny', matchedRuleId: null }]);
		});

		it('applies floor attachments before normal ones', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ projectId: null }));
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{
					policyId: 'normal',
					rules: [{ id: 'allow-slack', action: 'allow', selector: { kind: 'name', value: SLACK } }],
					priority: 0,
					isFloor: false,
				},
				{
					policyId: 'floor',
					rules: [
						{
							id: 'deny-package',
							action: 'deny',
							selector: { kind: 'package', value: 'n8n-nodes-base' },
						},
					],
					priority: 0,
					isFloor: true,
				},
			]);

			const result = await service.getInstanceAccess(KIND, [SLACK]);

			expect(result.types).toEqual([
				{ name: SLACK, access: 'deny', matchedRuleId: 'deny-package' },
			]);
		});

		it('judges a generated tool variant by its base type', async () => {
			const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName: name === GMAIL_TOOL ? GMAIL : name,
				isSyntheticTool: name === GMAIL_TOOL,
			}));
			givenInstanceRules([
				{ id: 'deny-gmail', action: 'deny', selector: { kind: 'name', value: GMAIL } },
			]);

			const result = await service.getInstanceAccess(KIND, [GMAIL_TOOL]);

			expect(result.types).toEqual([
				{ name: GMAIL_TOOL, access: 'deny', matchedRuleId: 'deny-gmail' },
			]);
		});

		it('reads the database, not the snapshot', async () => {
			givenInstanceRules([]);

			await service.getInstanceAccess(KIND, [SLACK]);

			expect(snapshot.read).not.toHaveBeenCalled();
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(KIND, null, ROOT);
		});

		describe('credential types', () => {
			beforeEach(() => {
				Object.defineProperty(loadNodesAndCredentials, 'knownCredentials', {
					configurable: true,
					value: {
						oAuth2Api: { className: '', sourcePath: '' },
						googleOAuth2Api: { className: '', sourcePath: '', extends: ['oAuth2Api'] },
						googleSheetsOAuth2Api: {
							className: '',
							sourcePath: '',
							extends: ['googleOAuth2Api'],
						},
						slackApi: { className: '', sourcePath: '' },
					},
				});
			});

			afterEach(() => {
				delete (loadNodesAndCredentials as { knownCredentials?: unknown }).knownCredentials;
			});

			it('gives every type that extends a parent, at any depth, the access of the extends rule', async () => {
				givenInstanceRules(
					[
						{
							id: 'deny-oauth2',
							action: 'deny',
							selector: { kind: 'extends', value: 'oAuth2Api' },
						},
					],
					{ kind: CREDENTIAL_TYPES_KIND },
				);

				const result = await service.getInstanceAccess(CREDENTIAL_TYPES_KIND, [
					'oAuth2Api',
					'googleOAuth2Api',
					'googleSheetsOAuth2Api',
					'slackApi',
				]);

				expect(result.types).toEqual([
					{ name: 'oAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
					{ name: 'googleOAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
					{ name: 'googleSheetsOAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
					{ name: 'slackApi', access: 'allow', matchedRuleId: null },
				]);
			});

			it('lets an earlier name rule decide a type that an extends rule also covers', async () => {
				givenInstanceRules(
					[
						{
							id: 'allow-sheets',
							action: 'allow',
							selector: { kind: 'name', value: 'googleSheetsOAuth2Api' },
						},
						{
							id: 'deny-oauth2',
							action: 'deny',
							selector: { kind: 'extends', value: 'oAuth2Api' },
						},
					],
					{ kind: CREDENTIAL_TYPES_KIND },
				);

				const result = await service.getInstanceAccess(CREDENTIAL_TYPES_KIND, [
					'googleSheetsOAuth2Api',
					'googleOAuth2Api',
				]);

				expect(result.types).toEqual([
					{ name: 'googleSheetsOAuth2Api', access: 'allow', matchedRuleId: 'allow-sheets' },
					{ name: 'googleOAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
				]);
			});
		});
	});

	describe('getProjectAccess', () => {
		const PROJECT_ID = 'project-1';
		const SLACK = 'n8n-nodes-base.slack';
		const NOTION = 'n8n-nodes-base.notion';
		const GMAIL = 'n8n-nodes-base.gmail';
		const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';

		type ScopeSetup = {
			rules: PolicyRule[];
			defaultAction?: TypeAvailabilityPolicyScope['defaultAction'];
			version?: number;
		};

		/** `project: null` leaves the project without a scope row. */
		function givenScopes(instance: ScopeSetup, project: ScopeSetup | null) {
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) => {
				const setup = projectId === null ? instance : project;
				if (!setup) return null;
				return makeScope({
					id: projectId === null ? 'instance-scope' : 'project-scope',
					projectId,
					defaultAction: setup.defaultAction ?? 'allow',
					version: setup.version ?? 1,
				});
			});
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) => [
				{
					policyId: `${scopeId}-policy`,
					rules: scopeId === 'instance-scope' ? instance.rules : (project?.rules ?? []),
					priority: 0,
					isFloor: false,
				},
			]);
		}

		const delegateNotion: PolicyRule = {
			id: 'delegate-notion',
			action: 'delegate',
			selector: { kind: 'name', value: NOTION },
		};

		it('reports a delegated type that the project opts in to as allowed by the project', async () => {
			givenScopes(
				{ rules: [delegateNotion] },
				{
					rules: [
						{ id: 'allow-notion', action: 'allow', selector: { kind: 'name', value: NOTION } },
					],
				},
			);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [NOTION]);

			expect(result.types).toEqual([
				{
					name: NOTION,
					access: 'allow',
					scope: 'project',
					matchedRuleId: 'allow-notion',
					optInAvailable: false,
					blockedAllow: false,
					instanceAccess: 'delegate',
				},
			]);
		});

		it('reports a type that the instance restricts as restricted by the instance, with the project allow blocked', async () => {
			givenScopes(
				{ rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }] },
				{
					rules: [{ id: 'allow-slack', action: 'allow', selector: { kind: 'name', value: SLACK } }],
				},
			);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [SLACK]);

			expect(result.types).toEqual([
				{
					name: SLACK,
					access: 'deny',
					scope: 'instance',
					matchedRuleId: 'deny-slack',
					optInAvailable: false,
					blockedAllow: true,
					instanceAccess: 'deny',
				},
			]);
		});

		it('flags a blocked project allow for each type that a package rule matches and the instance restricts', async () => {
			givenScopes(
				{ rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }] },
				{
					rules: [
						{
							id: 'allow-base',
							action: 'allow',
							selector: { kind: 'package', value: 'n8n-nodes-base' },
						},
					],
				},
			);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [GMAIL, SLACK]);

			expect(result.types).toEqual([
				expect.objectContaining({ name: GMAIL, access: 'allow', blockedAllow: false }),
				expect.objectContaining({ name: SLACK, access: 'deny', blockedAllow: true }),
			]);
		});

		it('reports a delegated type without an opt-in as restricted by the instance, with opt-in available', async () => {
			givenScopes({ rules: [delegateNotion] }, null);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [NOTION]);

			expect(result.types).toEqual([
				{
					name: NOTION,
					access: 'deny',
					scope: 'instance',
					matchedRuleId: 'delegate-notion',
					optInAvailable: true,
					blockedAllow: false,
					instanceAccess: 'delegate',
				},
			]);
		});

		it('reports a delegated type under a project deny default as restricted by the project, with opt-in available', async () => {
			givenScopes({ rules: [delegateNotion] }, { rules: [], defaultAction: 'deny' });

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [NOTION]);

			expect(result.types).toEqual([
				{
					name: NOTION,
					access: 'deny',
					scope: 'project',
					matchedRuleId: null,
					optInAvailable: true,
					blockedAllow: false,
					instanceAccess: 'delegate',
				},
			]);
		});

		it('reports a type that only the project restricts as restricted by the project', async () => {
			givenScopes(
				{ rules: [] },
				{ rules: [{ id: 'deny-gmail', action: 'deny', selector: { kind: 'name', value: GMAIL } }] },
			);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [GMAIL, SLACK]);

			expect(result.types).toEqual([
				{
					name: GMAIL,
					access: 'deny',
					scope: 'project',
					matchedRuleId: 'deny-gmail',
					optInAvailable: false,
					blockedAllow: false,
					instanceAccess: 'allow',
				},
				{
					name: SLACK,
					access: 'allow',
					scope: 'instance',
					matchedRuleId: null,
					optInAvailable: false,
					blockedAllow: false,
					instanceAccess: 'allow',
				},
			]);
		});

		it('reports the version of each scope it read', async () => {
			givenScopes({ rules: [], version: 7 }, { rules: [], version: 3 });

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [SLACK]);

			expect(result).toMatchObject({ instanceVersion: 7, projectVersion: 3 });
		});

		it('reports version 0 for a project without a policy', async () => {
			givenScopes({ rules: [], version: 7 }, null);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [SLACK]);

			expect(result).toMatchObject({ instanceVersion: 7, projectVersion: 0 });
		});

		it('throws ProjectNotFoundError for an unknown project, before reading a scope', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([]);

			await expect(service.getProjectAccess(KIND, PROJECT_ID, [SLACK])).rejects.toThrow(
				ProjectNotFoundError,
			);
			expect(scopeRepository.findScopeByKindAndProject).not.toHaveBeenCalled();
		});

		it('reports the instance rows for a personal project', async () => {
			projectRepository.findTypesByIds.mockResolvedValue([{ id: PROJECT_ID, type: 'personal' }]);
			givenScopes(
				{
					rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }],
					version: 7,
				},
				null,
			);

			const result = await service.getProjectAccess(KIND, PROJECT_ID, [SLACK]);

			expect(result).toMatchObject({ instanceVersion: 7, projectVersion: 0 });
			expect(result.types).toEqual([
				expect.objectContaining({ name: SLACK, access: 'deny', scope: 'instance' }),
			]);
		});

		it('reads the database, not the snapshot', async () => {
			givenScopes({ rules: [] }, { rules: [] });

			await service.getProjectAccess(KIND, PROJECT_ID, [SLACK]);

			expect(snapshot.read).not.toHaveBeenCalled();
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(KIND, null, ROOT);
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(
				KIND,
				PROJECT_ID,
				ROOT,
			);
		});

		it('lists each scope against its own rules, and keeps a row that either scope lists', async () => {
			const denyGmailTool: PolicyRule = {
				id: 'deny-gmail-tool',
				action: 'deny',
				selector: { kind: 'name', value: GMAIL_TOOL },
			};
			givenScopes({ rules: [delegateNotion] }, { rules: [denyGmailTool] });
			const listTypesCalls: Array<[unknown[], readonly PolicyRule[]]> = [];
			// Lists a tool variant only when a rule decides it, as `listedNodeTypes` does.
			const listTypes: ListTypes = (types, rules) => {
				listTypesCalls.push([[...types], rules]);
				return types.filter((type) => type.name !== GMAIL_TOOL || type.matchedRuleId !== null);
			};

			const result = await service.getProjectAccess(
				KIND,
				PROJECT_ID,
				[NOTION, GMAIL, GMAIL_TOOL],
				listTypes,
			);

			expect(listTypesCalls).toEqual([
				[
					[
						expect.objectContaining({ name: NOTION, matchedRuleId: 'delegate-notion' }),
						expect.objectContaining({ name: GMAIL, matchedRuleId: null }),
						expect.objectContaining({ name: GMAIL_TOOL, matchedRuleId: null }),
					],
					[delegateNotion],
				],
				[
					[
						expect.objectContaining({ name: NOTION, matchedRuleId: null }),
						expect.objectContaining({ name: GMAIL, matchedRuleId: null }),
						expect.objectContaining({ name: GMAIL_TOOL, matchedRuleId: 'deny-gmail-tool' }),
					],
					[denyGmailTool],
				],
			]);
			expect(result.types).toEqual([
				expect.objectContaining({ name: NOTION, scope: 'instance' }),
				expect.objectContaining({ name: GMAIL, scope: 'instance' }),
				{
					name: GMAIL_TOOL,
					access: 'deny',
					scope: 'project',
					matchedRuleId: 'deny-gmail-tool',
					optInAvailable: false,
					blockedAllow: false,
					instanceAccess: 'allow',
				},
			]);
		});

		it('adds no row when neither scope lists the type', async () => {
			givenScopes({ rules: [] }, { rules: [] });
			const listTypes: ListTypes = (types) => types.filter((type) => type.name !== GMAIL_TOOL);

			const result = await service.getProjectAccess(
				KIND,
				PROJECT_ID,
				[GMAIL, GMAIL_TOOL],
				listTypes,
			);

			expect(result.types.map((type) => type.name)).toEqual([GMAIL]);
		});
	});

	describe('access writes', () => {
		const SLACK = 'n8n-nodes-base.slack';
		const NOTION = 'n8n-nodes-base.notion';
		const GMAIL = 'n8n-nodes-base.gmail';

		type ScopeSetup = {
			id: string;
			rules: PolicyRule[];
			defaultAction?: TypeAvailabilityPolicyScope['defaultAction'];
			version: number;
		};

		/**
		 * One document on each scope. The write of `written` ends at `version + 1`, and a read after
		 * the write returns `laterVersion`, as when another admin saves right after.
		 */
		function givenScopes(
			instance: ScopeSetup,
			project: ScopeSetup | null,
			written: 'instance' | 'project',
			laterVersion = 99,
		) {
			const setupOf = (projectId: string | null) => (projectId === null ? instance : project);
			let writtenReads = 0;
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) => {
				const setup = setupOf(projectId);
				if (!setup) return null;
				const isWritten = (projectId === null) === (written === 'instance');
				// The read before the write and the locked read in the write see the stored version.
				const version = isWritten && ++writtenReads > 2 ? laterVersion : setup.version;
				return makeScope({
					id: setup.id,
					projectId,
					defaultAction: setup.defaultAction ?? 'allow',
					version,
				});
			});
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) => {
				const setup = scopeId === instance.id ? instance : project;
				return setup
					? [{ policyId: `${setup.id}-policy`, rules: setup.rules, priority: 0, isFloor: false }]
					: [];
			});
			const writtenSetup = written === 'instance' ? instance : project!;
			attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue([writtenSetup.id]);
			policyRepository.findByIdAndKind.mockResolvedValue(
				makePolicy({ id: `${writtenSetup.id}-policy`, rules: writtenSetup.rules }),
			);
			policyRepository.updateRules.mockImplementation(async (id, rules) =>
				makePolicy({ id, rules: [...rules], version: 2 }),
			);
			scopeRepository.findScopeById.mockResolvedValue(
				makeScope({
					id: writtenSetup.id,
					projectId: written === 'instance' ? null : PROJECT_ID,
					defaultAction: writtenSetup.defaultAction ?? 'allow',
					version: writtenSetup.version + 1,
				}),
			);
		}

		describe('setInstanceTypeAccess', () => {
			it('returns the access of the version that the write left, not of a later read', async () => {
				givenScopes({ id: 'instance-scope', rules: [], version: 4 }, null, 'instance');

				const result = await service.setInstanceTypeAccess(
					KIND,
					[{ type: SLACK, access: 'deny' }],
					4,
					'user-1',
					[SLACK, GMAIL],
				);

				const [rule] = result.rules;
				expect(result.version).toBe(5);
				expect(result.access).toEqual({
					scopeId: 'instance-scope',
					version: 5,
					defaultAction: 'allow',
					types: [
						{ name: SLACK, access: 'deny', matchedRuleId: rule.id },
						{ name: GMAIL, access: 'allow', matchedRuleId: null },
					],
				});
			});

			it('returns the access of the read version when the change leaves the rules as they are', async () => {
				givenScopes({ id: 'instance-scope', rules: [RULE], version: 4 }, null, 'instance');

				const result = await service.setInstanceTypeAccess(KIND, [], 4, 'user-1', [SLACK]);

				expect(transactionRunner.run).not.toHaveBeenCalled();
				expect(result.access).toEqual({
					scopeId: 'instance-scope',
					version: 4,
					defaultAction: 'allow',
					types: [{ name: SLACK, access: 'deny', matchedRuleId: RULE.id }],
				});
			});

			it('lists the types with the rules that the write left', async () => {
				givenScopes({ id: 'instance-scope', rules: [], version: 4 }, null, 'instance');
				const listTypes: ListTypes = (types, rules) =>
					types.filter((type) => rules.some((rule) => rule.id === type.matchedRuleId));

				const result = await service.setInstanceTypeAccess(
					KIND,
					[{ type: SLACK, access: 'deny' }],
					4,
					'user-1',
					[SLACK, GMAIL],
					listTypes,
				);

				expect(result.access.types.map(({ name }) => name)).toEqual([SLACK]);
			});

			it('fails with a conflict and returns no access when the version is old', async () => {
				givenScopes({ id: 'instance-scope', rules: [], version: 4 }, null, 'instance');

				await expect(
					service.setInstanceTypeAccess(KIND, [{ type: SLACK, access: 'deny' }], 3, 'user-1', [
						SLACK,
					]),
				).rejects.toThrow(ConflictError);
			});
		});

		describe('setProjectTypeAccess', () => {
			const delegateNotion: PolicyRule = {
				id: 'delegate-notion',
				action: 'delegate',
				selector: { kind: 'name', value: NOTION },
			};

			it('composes the written project policy with the instance policy', async () => {
				givenScopes(
					{ id: 'instance-scope', rules: [delegateNotion], version: 3 },
					{ id: 'project-scope', rules: [], version: 1 },
					'project',
				);

				const result = await service.setProjectTypeAccess(
					KIND,
					PROJECT_ID,
					[{ type: NOTION, access: 'allow' }],
					1,
					'user-1',
					[NOTION, GMAIL],
				);

				const [rule] = result.rules;
				expect(result.version).toBe(2);
				expect(result.access).toEqual({
					instanceVersion: 3,
					projectVersion: 2,
					types: [
						{
							name: NOTION,
							access: 'allow',
							scope: 'project',
							instanceAccess: 'delegate',
							matchedRuleId: rule.id,
							optInAvailable: false,
							blockedAllow: false,
						},
						{
							name: GMAIL,
							access: 'allow',
							scope: 'instance',
							instanceAccess: 'allow',
							matchedRuleId: null,
							optInAvailable: false,
							blockedAllow: false,
						},
					],
				});
			});

			it('reads nothing of the instance policy after the write', async () => {
				givenScopes(
					{ id: 'instance-scope', rules: [], version: 3 },
					{ id: 'project-scope', rules: [], version: 1 },
					'project',
				);
				const readScope = scopeRepository.findScopeByKindAndProject.getMockImplementation()!;
				scopeRepository.findScopeByKindAndProject.mockImplementation(
					async (kind, projectId, ...rest) => {
						if (projectId === null && transactionRunner.run.mock.calls.length > 0) {
							throw new Error('read after the write');
						}
						return await readScope(kind, projectId, ...rest);
					},
				);

				const result = await service.setProjectTypeAccess(
					KIND,
					PROJECT_ID,
					[{ type: SLACK, access: 'deny' }],
					1,
					'user-1',
					[SLACK],
				);

				expect(transactionRunner.run).toHaveBeenCalled();
				expect(result.access).toMatchObject({ instanceVersion: 3, projectVersion: 2 });
			});
		});
	});

	describe('evaluateComposedType', () => {
		const PROJECT_ID = 'project-1';
		const TYPE = 'n8n-nodes-base.slack';

		it('reads the instance and project scopes and composes their verdicts', async () => {
			const instanceScope = makeScope({ projectId: null, defaultAction: 'delegate', version: 1 });
			const projectScope = makeScope({
				id: 'scope-2',
				projectId: PROJECT_ID,
				defaultAction: 'deny',
				version: 1,
			});
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instanceScope : projectScope,
			);
			const projectAllowRule: PolicyRule = {
				id: 'project-allow',
				action: 'allow',
				selector: { kind: 'name', value: TYPE },
			};
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) =>
				scopeId === projectScope.id
					? [{ policyId: 'p1', rules: [projectAllowRule], priority: 0, isFloor: false }]
					: [],
			);

			const result = await service.evaluateComposedType(KIND, PROJECT_ID, TYPE);

			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(KIND, null, ROOT);
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(
				KIND,
				PROJECT_ID,
				ROOT,
			);
			expect(result).toEqual({
				action: 'allow',
				scope: 'project',
				matchedRuleId: 'project-allow',
				optInAvailable: false,
			});
		});

		it('lets an instance deny win over an unconfigured project', async () => {
			const denyRule: PolicyRule = {
				id: 'instance-deny',
				action: 'deny',
				selector: { kind: 'name', value: TYPE },
			};
			const instanceScope = makeScope({ projectId: null, defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instanceScope : null,
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'p1', rules: [denyRule], priority: 0, isFloor: false },
			]);

			const result = await service.evaluateComposedType(KIND, PROJECT_ID, TYPE);

			expect(result).toEqual({
				action: 'deny',
				scope: 'instance',
				matchedRuleId: 'instance-deny',
				optInAvailable: false,
			});
		});

		it('matches a credential type against a package rule via the loader that loaded it', async () => {
			const CREDENTIAL_TYPE = 'slackApi';
			loadNodesAndCredentials.loaders = {
				'n8n-nodes-base': makeLoader('n8n-nodes-base', {
					known: {
						nodes: {},
						credentials: {
							[CREDENTIAL_TYPE]: { className: 'SlackApi', sourcePath: 'SlackApi.credentials.js' },
						},
					},
				}),
			};
			const packageDenyRule: PolicyRule = {
				id: 'deny-package',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-base' },
			};
			const instanceScope = makeScope({
				kind: CREDENTIAL_TYPES_KIND,
				projectId: null,
				defaultAction: 'allow',
				version: 1,
			});
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instanceScope : null,
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'p1', rules: [packageDenyRule], priority: 0, isFloor: false },
			]);

			const result = await service.evaluateComposedType(
				CREDENTIAL_TYPES_KIND,
				PROJECT_ID,
				CREDENTIAL_TYPE,
			);

			expect(result).toEqual({
				action: 'deny',
				scope: 'instance',
				matchedRuleId: 'deny-package',
				optInAvailable: false,
			});
		});

		it('never matches a credential type against a package rule under the node-types dot-split convention', async () => {
			const CREDENTIAL_TYPE = 'slackApi';
			const packageDenyRule: PolicyRule = {
				id: 'deny-package',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-base' },
			};
			const instanceScope = makeScope({ projectId: null, defaultAction: 'allow', version: 1 });
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instanceScope : null,
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'p1', rules: [packageDenyRule], priority: 0, isFloor: false },
			]);

			// Evaluated under `node-types`, a bare credential type name has no dot to split on,
			// so the package selector cannot match it: nothing denies.
			const result = await service.evaluateComposedType(KIND, PROJECT_ID, CREDENTIAL_TYPE);

			expect(result).toEqual({
				action: 'allow',
				scope: 'instance',
				matchedRuleId: null,
				optInAvailable: false,
			});
		});
	});

	describe('evaluateComposedTypes', () => {
		const PROJECT_ID = 'project-1';

		it('reads each scope once and composes a verdict for every type', async () => {
			const instanceDeny: PolicyRule = {
				id: 'instance-deny',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.executeCommand' },
			};
			const instanceDelegate: PolicyRule = {
				id: 'instance-delegate',
				action: 'delegate',
				selector: { kind: 'name', value: 'n8n-nodes-base.code' },
			};
			const projectDeny: PolicyRule = {
				id: 'project-deny',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			};
			const instanceScope = makeScope({ projectId: null, defaultAction: 'allow' });
			const projectScope = makeScope({
				id: 'scope-2',
				projectId: PROJECT_ID,
				defaultAction: 'allow',
			});
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				projectId === null ? instanceScope : projectScope,
			);
			attachmentRepository.listAttachmentsForScope.mockImplementation(async (scopeId) => [
				{
					policyId: 'p1',
					rules: scopeId === projectScope.id ? [projectDeny] : [instanceDeny, instanceDelegate],
					priority: 0,
					isFloor: false,
				},
			]);

			const result = await service.evaluateComposedTypes(KIND, PROJECT_ID, [
				'n8n-nodes-base.gmail',
				'n8n-nodes-base.executeCommand',
				'n8n-nodes-base.code',
				'n8n-nodes-base.slack',
			]);

			expect(result).toEqual([
				{
					name: 'n8n-nodes-base.gmail',
					action: 'allow',
					scope: 'instance',
					matchedRuleId: null,
					optInAvailable: false,
				},
				{
					name: 'n8n-nodes-base.executeCommand',
					action: 'deny',
					scope: 'instance',
					matchedRuleId: 'instance-deny',
					optInAvailable: false,
				},
				{
					name: 'n8n-nodes-base.code',
					action: 'deny',
					scope: 'instance',
					matchedRuleId: 'instance-delegate',
					optInAvailable: true,
				},
				{
					name: 'n8n-nodes-base.slack',
					action: 'deny',
					scope: 'project',
					matchedRuleId: 'project-deny',
					optInAvailable: false,
				},
			]);
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledTimes(2);
			expect(attachmentRepository.listAttachmentsForScope).toHaveBeenCalledTimes(2);
		});

		it('returns an empty list when there are no types', async () => {
			const result = await service.evaluateComposedTypes(KIND, PROJECT_ID, []);

			expect(result).toEqual([]);
		});
	});

	describe('availabilityFor', () => {
		const verdict = (overrides: Partial<ComposedTypeVerdict>): ComposedTypeVerdict => ({
			name: 'n8n-nodes-base.slack',
			action: 'allow',
			scope: 'instance',
			matchedRuleId: null,
			optInAvailable: false,
			...overrides,
		});

		afterEach(() => {
			vi.restoreAllMocks();
			delete (loadNodesAndCredentials as { knownCredentials?: unknown }).knownCredentials;
		});

		it('evaluates every known node type, including synthesized tool variants', async () => {
			Object.defineProperty(loadNodesAndCredentials, 'knownNodes', {
				configurable: true,
				value: {
					'n8n-nodes-base.slack': { className: 'Slack', sourcePath: '' },
					'n8n-nodes-base.slackTool': { className: 'Slack', sourcePath: '' },
				},
			});
			const evaluate = vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([]);

			await service.availabilityFor(NODE_TYPES_KIND, 'project-1');

			expect(evaluate).toHaveBeenCalledWith(NODE_TYPES_KIND, 'project-1', [
				'n8n-nodes-base.slack',
				'n8n-nodes-base.slackTool',
			]);
		});

		it('evaluates every known credential type', async () => {
			Object.defineProperty(loadNodesAndCredentials, 'knownCredentials', {
				configurable: true,
				value: {
					slackApi: { className: 'SlackApi', sourcePath: '' },
					githubApi: { className: 'GithubApi', sourcePath: '' },
				},
			});
			const evaluate = vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([]);

			await service.availabilityFor(CREDENTIAL_TYPES_KIND, 'project-1');

			expect(evaluate).toHaveBeenCalledWith(CREDENTIAL_TYPES_KIND, 'project-1', [
				'slackApi',
				'githubApi',
			]);
		});

		it('reports an available type without a reason', async () => {
			vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([
				verdict({ matchedRuleId: 'r1' }),
			]);

			const result = await service.availabilityFor(NODE_TYPES_KIND, 'project-1');

			expect(result).toStrictEqual([{ name: 'n8n-nodes-base.slack', available: true }]);
		});

		it('reports the denying scope and rule of an unavailable type', async () => {
			vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([
				verdict({ action: 'deny', scope: 'project', matchedRuleId: 'r1' }),
			]);

			const result = await service.availabilityFor(NODE_TYPES_KIND, 'project-1');

			expect(result).toStrictEqual([
				{ name: 'n8n-nodes-base.slack', available: false, scope: 'project', matchedRuleId: 'r1' },
			]);
		});

		it('omits matchedRuleId when the scope default action denied', async () => {
			vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([
				verdict({ action: 'deny', scope: 'project' }),
			]);

			const result = await service.availabilityFor(NODE_TYPES_KIND, 'project-1');

			expect(result).toStrictEqual([
				{ name: 'n8n-nodes-base.slack', available: false, scope: 'project' },
			]);
		});

		it('marks an unmet delegation as opt-in available', async () => {
			vi.spyOn(service, 'evaluateComposedTypes').mockResolvedValue([
				verdict({
					action: 'deny',
					scope: 'instance',
					matchedRuleId: 'delegate-rule',
					optInAvailable: true,
				}),
			]);

			const result = await service.availabilityFor(NODE_TYPES_KIND, 'project-1');

			expect(result).toStrictEqual([
				{
					name: 'n8n-nodes-base.slack',
					available: false,
					scope: 'instance',
					matchedRuleId: 'delegate-rule',
					optInAvailable: true,
				},
			]);
		});
	});

	describe('evaluateComposedTypesFor', () => {
		const PROJECT_ID = 'project-1';
		const TYPE = 'n8n-nodes-base.slack';

		it('reports the version of both scopes it read', async () => {
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				makeScope(
					projectId === null
						? { projectId: null, version: 4 }
						: { id: 'scope-2', projectId: PROJECT_ID, version: 2 },
				),
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);

			const result = await service.evaluateComposedTypesFor(KIND, PROJECT_ID, [TYPE]);

			expect(result.versions).toEqual([
				{ scope: 'instance', version: 4 },
				{ scope: 'project', version: 2 },
			]);
		});

		it('reports version 0 for a scope that has no row yet', async () => {
			scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);

			const result = await service.evaluateComposedTypesFor(KIND, PROJECT_ID, [TYPE]);

			expect(result.versions).toEqual([
				{ scope: 'instance', version: 0 },
				{ scope: 'project', version: 0 },
			]);
			expect(result.verdicts).toEqual([
				{
					name: TYPE,
					action: 'allow',
					scope: 'instance',
					matchedRuleId: null,
					optInAvailable: false,
				},
			]);
		});

		describe('with no project scope', () => {
			it('reads only the instance scope', async () => {
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(
					makeScope({ projectId: null, version: 4 }),
				);
				attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);

				const result = await service.evaluateComposedTypesFor(KIND, null, [TYPE]);

				expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledTimes(1);
				expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(KIND, null, ROOT);
				expect(result.versions).toEqual([{ scope: 'instance', version: 4 }]);
			});

			it('still lets an instance deny decide', async () => {
				const denyRule: PolicyRule = {
					id: 'instance-deny',
					action: 'deny',
					selector: { kind: 'name', value: TYPE },
				};
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ projectId: null }));
				attachmentRepository.listAttachmentsForScope.mockResolvedValue([
					{ policyId: 'p1', rules: [denyRule], priority: 0, isFloor: false },
				]);

				const result = await service.evaluateComposedTypesFor(KIND, null, [TYPE]);

				expect(result.verdicts[0]).toEqual({
					name: TYPE,
					action: 'deny',
					scope: 'instance',
					matchedRuleId: 'instance-deny',
					optInAvailable: false,
				});
			});

			it('denies an instance delegate, which no project can satisfy here', async () => {
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(
					makeScope({ projectId: null, defaultAction: 'delegate' }),
				);
				attachmentRepository.listAttachmentsForScope.mockResolvedValue([]);

				const result = await service.evaluateComposedTypesFor(KIND, null, [TYPE]);

				expect(result.verdicts[0]).toEqual({
					name: TYPE,
					action: 'deny',
					scope: 'instance',
					matchedRuleId: null,
					optInAvailable: true,
				});
			});
		});

		describe('tool variants', () => {
			const GMAIL = 'n8n-nodes-base.gmail';
			const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';

			beforeEach(() => {
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ projectId: null }));
				attachmentRepository.listAttachmentsForScope.mockResolvedValue([
					{
						policyId: 'p1',
						rules: [{ id: 'deny-gmail', action: 'deny', selector: { kind: 'name', value: GMAIL } }],
						priority: 0,
						isFloor: false,
					},
				]);
			});

			it('judges a node type by the base name the registry resolves it to', async () => {
				nodeTypes.resolveBaseName.mockImplementation((name) => ({
					baseName: name === GMAIL_TOOL ? GMAIL : name,
					isSyntheticTool: name === GMAIL_TOOL,
				}));

				const result = await service.evaluateComposedTypesFor(KIND, null, [GMAIL_TOOL]);

				expect(result.verdicts).toEqual([
					{
						name: GMAIL_TOOL,
						action: 'deny',
						scope: 'instance',
						matchedRuleId: 'deny-gmail',
						optInAvailable: false,
					},
				]);
			});

			it('does not resolve a base name for a credential type', async () => {
				await service.evaluateComposedTypesFor(CREDENTIAL_TYPES_KIND, null, ['gmailApi']);

				expect(nodeTypes.resolveBaseName).not.toHaveBeenCalled();
			});
		});
	});

	describe('reading the snapshot', () => {
		const PROJECT_ID = 'project-1';
		const TYPE = 'n8n-nodes-base.slack';

		// The composer evaluates `attachments`, so the rules are mirrored into one attachment.
		function loadedPolicy(overrides: Partial<EffectivePolicy>): EffectivePolicy {
			const rules = overrides.rules ?? [];
			const attachments =
				rules.length === 0 ? [] : [{ policyId: 'p1', rules, priority: 0, isFloor: false }];

			return { ...unconfiguredScope(KIND, null), attachments, ...overrides };
		}

		function givenSnapshotScopes(instance: EffectivePolicy, project: EffectivePolicy) {
			snapshot.read.mockImplementation((_kind, projectId) =>
				projectId === null ? instance : project,
			);
		}

		it('decides from the snapshot rules without reading a repository', async () => {
			givenSnapshotScopes(
				loadedPolicy({ scopeId: 'scope-1', version: 4, rules: [RULE] }),
				loadedPolicy({ scopeId: 'scope-2', projectId: PROJECT_ID, version: 2 }),
			);

			const result = await service.evaluateComposedTypesFor(KIND, PROJECT_ID, [TYPE]);

			expect(result.verdicts).toEqual([
				{
					name: TYPE,
					action: 'deny',
					scope: 'instance',
					matchedRuleId: 'r1',
					optInAvailable: false,
				},
			]);
			expect(result.versions).toEqual([
				{ scope: 'instance', version: 4 },
				{ scope: 'project', version: 2 },
			]);
			expect(scopeRepository.findScopeByKindAndProject).not.toHaveBeenCalled();
			expect(attachmentRepository.listAttachmentsForScope).not.toHaveBeenCalled();
		});

		it('falls back to the repositories when the snapshot has not loaded', async () => {
			snapshot.read.mockReturnValue(null);
			scopeRepository.findScopeByKindAndProject.mockImplementation(async (_kind, projectId) =>
				makeScope(
					projectId === null
						? { projectId: null, version: 4 }
						: { id: 'scope-2', projectId: PROJECT_ID, version: 2 },
				),
			);
			attachmentRepository.listAttachmentsForScope.mockResolvedValue([
				{ policyId: 'p1', rules: [RULE], priority: 0, isFloor: false },
			]);

			const result = await service.evaluateComposedTypesFor(KIND, PROJECT_ID, [TYPE]);

			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(KIND, null, ROOT);
			expect(scopeRepository.findScopeByKindAndProject).toHaveBeenCalledWith(
				KIND,
				PROJECT_ID,
				ROOT,
			);
			expect(result.verdicts[0]).toMatchObject({ action: 'deny', matchedRuleId: 'r1' });
			expect(result.versions).toEqual([
				{ scope: 'instance', version: 4 },
				{ scope: 'project', version: 2 },
			]);
		});

		describe('a type that is never policed', () => {
			const STICKY = 'n8n-nodes-base.stickyNote';
			const denyByDefault = () => loadedPolicy({ scopeId: 'scope-1', defaultAction: 'deny' });

			beforeEach(() => {
				Object.defineProperty(loadNodesAndCredentials, 'knownNodes', {
					configurable: true,
					value: {
						[STICKY]: { className: '', sourcePath: '' },
						[TYPE]: { className: '', sourcePath: '' },
					},
				});
			});

			it('gets no verdict from evaluateComposedTypesFor under a default deny', async () => {
				givenSnapshotScopes(denyByDefault(), loadedPolicy({ scopeId: 'scope-2' }));

				const result = await service.evaluateComposedTypesFor(KIND, PROJECT_ID, [STICKY, TYPE]);

				expect(result.verdicts).toMatchObject([{ name: TYPE, action: 'deny' }]);
			});

			it('gets no verdict from evaluateComposedTypesForAllProjects under a default deny', async () => {
				givenSnapshotScopes(denyByDefault(), loadedPolicy({ scopeId: 'scope-2' }));
				snapshot.projectScopes.mockReturnValue([
					{ ...loadedPolicy({ scopeId: 'scope-2' }), projectId: PROJECT_ID } as EffectivePolicy & {
						projectId: string;
					},
				]);

				const result = await service.evaluateComposedTypesForAllProjects(KIND, [STICKY, TYPE]);

				expect(result.withoutProjectPolicy.map(({ name }) => name)).toEqual([TYPE]);
				expect(result.byProject[0].verdicts.map(({ name }) => name)).toEqual([TYPE]);
			});

			it('is left out of availabilityFor', async () => {
				givenSnapshotScopes(denyByDefault(), loadedPolicy({ scopeId: 'scope-2' }));

				const result = await service.availabilityFor(NODE_TYPES_KIND, PROJECT_ID);

				expect(result.map(({ name }) => name)).toEqual([TYPE]);
			});

			it('is still decided for the credential kind', async () => {
				givenSnapshotScopes(
					loadedPolicy({ scopeId: 'scope-1', defaultAction: 'deny' }),
					loadedPolicy({ scopeId: 'scope-2' }),
				);

				const result = await service.evaluateComposedTypesFor(CREDENTIAL_TYPES_KIND, PROJECT_ID, [
					STICKY,
				]);

				expect(result.verdicts).toMatchObject([{ name: STICKY, action: 'deny' }]);
			});

			it('keeps the admin per-project access answer', async () => {
				projectRepository.findTeamProjectIds.mockResolvedValue(['project-a']);
				snapshot.read.mockReturnValue(denyByDefault());
				snapshot.projectScopes.mockReturnValue([]);

				const result = await service.getTypeProjectAccess(KIND, STICKY);

				expect(result.projects).toEqual([
					{ projectId: 'project-a', access: 'deny', source: 'instance-lock' },
				]);
			});
		});

		describe('evaluateComposedTypesForAllProjects', () => {
			it('uses the snapshot project scopes without reading a repository', async () => {
				snapshot.read.mockReturnValue(loadedPolicy({ scopeId: 'scope-1' }));
				snapshot.projectScopes.mockReturnValue([
					loadedPolicy({
						scopeId: 'scope-2',
						projectId: 'project-a',
						rules: [RULE],
					}) as EffectivePolicy & {
						projectId: string;
					},
					loadedPolicy({ scopeId: 'scope-3', projectId: 'project-b' }) as EffectivePolicy & {
						projectId: string;
					},
				]);

				const result = await service.evaluateComposedTypesForAllProjects(KIND, [TYPE]);

				expect(snapshot.projectScopes).toHaveBeenCalledWith(KIND);
				expect(result.byProject.map(({ projectId }) => projectId)).toEqual([
					'project-a',
					'project-b',
				]);
				expect(result.byProject[0].verdicts[0]).toMatchObject({ action: 'deny', scope: 'project' });
				expect(result.byProject[1].verdicts[0]).toMatchObject({ action: 'allow' });
				expect(result.withoutProjectPolicy[0]).toMatchObject({ action: 'allow' });
				expect(scopeRepository.findProjectScopes).not.toHaveBeenCalled();
				expect(attachmentRepository.listAttachmentsForScopes).not.toHaveBeenCalled();
			});

			it('falls back to the repositories when the snapshot has not loaded', async () => {
				snapshot.read.mockReturnValue(null);
				snapshot.projectScopes.mockReturnValue(null);
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(null);
				scopeRepository.findProjectScopes.mockResolvedValue([
					makeScope({ id: 'scope-2', projectId: 'project-a' }) as TypeAvailabilityPolicyScope & {
						projectId: string;
					},
				]);
				attachmentRepository.listAttachmentsForScopes.mockResolvedValue(
					new Map([['scope-2', [{ policyId: 'p1', rules: [RULE], priority: 0, isFloor: false }]]]),
				);

				const result = await service.evaluateComposedTypesForAllProjects(KIND, [TYPE]);

				expect(scopeRepository.findProjectScopes).toHaveBeenCalledWith(KIND, {}, undefined);
				expect(attachmentRepository.listAttachmentsForScopes).toHaveBeenCalledWith(['scope-2'], {});
				expect(result.byProject).toHaveLength(1);
				expect(result.byProject[0].projectId).toBe('project-a');
				expect(result.byProject[0].verdicts[0]).toMatchObject({ action: 'deny', scope: 'project' });
			});
		});

		describe('getTypeProjectAccess', () => {
			const ALLOW_RULE: PolicyRule = { ...RULE, id: 'r-allow', action: 'allow' };
			const RULE_FOR_OTHER_TYPE: PolicyRule = {
				...RULE,
				id: 'r-other',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmail' },
			};

			const projectPolicy = (
				projectId: string,
				rules: PolicyRule[] = [],
			): ProjectEffectivePolicy => ({
				...loadedPolicy({ scopeId: `scope-${projectId}`, rules }),
				projectId,
			});

			function givenScopes(instance: EffectivePolicy, projects: ProjectEffectivePolicy[]) {
				snapshot.read.mockReturnValue(instance);
				snapshot.projectScopes.mockReturnValue(projects);
			}

			beforeEach(() => {
				projectRepository.findTeamProjectIds.mockResolvedValue(['project-a', 'project-b']);
			});

			it('throws NotFoundError for an unknown name and reads nothing', async () => {
				await expect(
					service.getTypeProjectAccess(KIND, 'n8n-nodes-base.doesNotExist'),
				).rejects.toThrow(NotFoundError);

				expect(snapshot.read).not.toHaveBeenCalled();
				expect(projectRepository.findTeamProjectIds).not.toHaveBeenCalled();
			});

			it('gives a team project without a scope row the unconfigured result', async () => {
				givenScopes(loadedPolicy({ scopeId: 'scope-1' }), []);

				const result = await service.getTypeProjectAccess(KIND, TYPE);

				expect(result.projects).toEqual([
					{ projectId: 'project-a', access: 'allow', source: 'instance' },
					{ projectId: 'project-b', access: 'allow', source: 'instance' },
				]);
			});

			it('leaves out a scope row whose project is not a team project', async () => {
				givenScopes(loadedPolicy({ scopeId: 'scope-1' }), [projectPolicy('personal-1', [RULE])]);

				const result = await service.getTypeProjectAccess(KIND, TYPE);

				expect(result.projects.map(({ projectId }) => projectId)).toEqual([
					'project-a',
					'project-b',
				]);
			});

			it.each([
				{
					case: 'instance deny',
					instanceRules: [RULE],
					projectRules: [ALLOW_RULE],
					expected: { access: 'deny', source: 'instance-lock' },
				},
				{
					case: 'instance delegate, bare project',
					instanceRules: [DELEGATE_RULE],
					projectRules: [],
					expected: { access: 'deny', source: 'instance' },
				},
				{
					case: 'instance delegate, project deny',
					instanceRules: [DELEGATE_RULE],
					projectRules: [RULE],
					expected: { access: 'deny', source: 'project' },
				},
				{
					case: 'instance delegate, project allow rule',
					instanceRules: [DELEGATE_RULE],
					projectRules: [ALLOW_RULE],
					expected: { access: 'allow', source: 'project' },
				},
				{
					case: 'instance allow, project deny',
					instanceRules: [],
					projectRules: [RULE],
					expected: { access: 'deny', source: 'project' },
				},
				{
					case: 'a project scope with no rule for the type',
					instanceRules: [],
					projectRules: [RULE_FOR_OTHER_TYPE],
					expected: { access: 'allow', source: 'instance' },
				},
			])('maps $case to $expected.source', async ({ instanceRules, projectRules, expected }) => {
				givenScopes(loadedPolicy({ scopeId: 'scope-1', rules: instanceRules }), [
					projectPolicy('project-a', projectRules),
				]);

				const result = await service.getTypeProjectAccess(KIND, TYPE);

				expect(result.projects[0]).toEqual({ projectId: 'project-a', ...expected });
			});

			it('reports the instance access before composition', async () => {
				givenScopes(loadedPolicy({ scopeId: 'scope-1', rules: [DELEGATE_RULE] }), []);

				const result = await service.getTypeProjectAccess(KIND, TYPE);

				expect(result.instance).toEqual({
					name: TYPE,
					access: 'delegate',
					matchedRuleId: DELEGATE_RULE.id,
				});
				expect(result.projects[0]).toMatchObject({ access: 'deny' });
			});
		});

		describe('after a write', () => {
			let committed: boolean;
			let committedAtRefresh: boolean | undefined;

			beforeEach(() => {
				committed = false;
				committedAtRefresh = undefined;
				transactionRunner.run.mockImplementation(async (_ctx, fn) => {
					const result = await fn(ROOT);
					committed = true;
					return result;
				});
				snapshot.refreshAfterWrite.mockImplementation(async () => {
					committedAtRefresh = committed;
				});
			});

			function expectRefreshedOnceAfterCommit() {
				expect(snapshot.refreshAfterWrite).toHaveBeenCalledTimes(1);
				expect(committedAtRefresh).toBe(true);
				expect(transactionRunner.run.mock.invocationCallOrder[0]).toBeLessThan(
					snapshot.refreshAfterWrite.mock.invocationCallOrder[0],
				);
			}

			it('refreshes once after setDefaultAction commits a changed scope', async () => {
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(makeScope({ version: 1 }));
				scopeRepository.updateDefaultAction.mockResolvedValue(
					makeScope({ defaultAction: 'deny', version: 2 }),
				);

				await service.setDefaultAction(KIND, null, 'deny', 1, 'user-2');

				expectRefreshedOnceAfterCommit();
			});

			it('refreshes once after createProjectPolicy commits', async () => {
				arrangeTeamProject();
				arrangeProjectScopes(BOTH_KINDS);

				await service.createProjectPolicy(PROJECT_ID, 'user-1');

				expectRefreshedOnceAfterCommit();
			});

			it('does not refresh when setDefaultAction changes nothing', async () => {
				scopeRepository.findScopeByKindAndProject.mockResolvedValue(
					makeScope({ defaultAction: 'deny', version: 1 }),
				);
				scopeRepository.updateDefaultAction.mockResolvedValue(
					makeScope({ defaultAction: 'deny', version: 1 }),
				);

				await service.setDefaultAction(KIND, null, 'deny', 1, 'user-2');

				expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
			});

			describe('updatePolicyDocument', () => {
				beforeEach(() => {
					scopeRepository.containsProjectScope.mockResolvedValue(false);
				});

				it('does not refresh when the document version does not change', async () => {
					const unchanged = makePolicy({ rules: [RULE], version: 1 });
					policyRepository.findByIdAndKind.mockResolvedValue(unchanged);
					policyRepository.updateRules.mockResolvedValue(unchanged);
					attachmentRepository.listScopeIdsAttachedToPolicy.mockResolvedValue(['scope-1']);
					scopeRepository.lockScopesByIds.mockResolvedValue(['scope-1']);

					await service.updatePolicyDocument(KIND, unchanged.id, [RULE], 1, 'user-2');

					expect(snapshot.refreshAfterWrite).not.toHaveBeenCalled();
				});
			});
		});
	});
});
