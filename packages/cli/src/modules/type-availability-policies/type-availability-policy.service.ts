import { isDeepStrictEqual } from 'node:util';

import type {
	InstanceTypeAccess,
	InstanceTypeAccessResponse,
	NodeTypeAvailability,
	NodeTypeAvailabilityScope,
	ProjectPolicyEffectiveCounts,
	ProjectPolicyKindSummary,
	ProjectTypeAccessResponse,
	TypeAccessChange,
	TypeProjectAccessResponse,
	TypeProjectPoliciesResponse,
} from '@n8n/api-types';
import { EventService, loginIdOf, ProjectNotFoundError } from '@n8n/backend-services';
import { ProjectRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { Service } from '@n8n/di';
import {
	CREDENTIAL_ONLY_NODE_PREFIX,
	getCredentialOnlyNodeCredentialType,
	isCredentialOnlyNodeType,
} from 'n8n-workflow';

import { BadRequestError, ConflictError, NotFoundError, UserError } from '@n8n/errors';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeTypes } from '@/node-types';

import { TypeAvailabilityPolicyAttachmentRepository } from './database/repositories/type-availability-policy-attachment.repository';
import { TypeAvailabilityPolicyScopeRepository } from './database/repositories/type-availability-policy-scope.repository';
import { TypeAvailabilityPolicyRepository } from './database/repositories/type-availability-policy.repository';
import type { TypeAvailabilityPolicy } from './database/entities/type-availability-policy.entity';
import type { TypeAvailabilityPolicyScope } from './database/entities/type-availability-policy-scope.entity';
import { toAvailabilityEntry, toTeamProjectTypeAccess } from './availability-entry';
import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND, UNPOLICED_NODE_TYPES } from './constants';
import {
	toEffectivePolicy,
	unconfiguredScope,
	UNCONFIGURED_VERSION,
	type EffectivePolicy,
	type ProjectEffectivePolicy,
} from './effective-policy';
import type { ListTypes } from './listed-node-types';
import {
	knownTypeNamesFor,
	loadedCheckFor,
	packageResolverFor,
	policedTypeFor,
} from './package-resolver';
import { applyAccessChanges, applyProjectAccessChanges } from './policy-access-changes';
import {
	evaluateComposedType,
	evaluateRules,
	isProjectAllowBlocked,
	orderedAttachments,
	type ComposedVerdict,
	type PolicedType,
} from './policy-evaluator';
import type { PolicyAction, PolicyAttachment, PolicyRule } from './policy-rule.types';
import { countWarningsByKind, lintPolicyRules, type PolicyRuleWarning } from './policy-rule-lint';
import { TypeAvailabilityPolicySnapshot } from './type-availability-policy-snapshot';

export type { EffectivePolicy } from './effective-policy';

export type EffectivePolicyWithWarnings = EffectivePolicy & {
	readonly warnings: readonly PolicyRuleWarning[];
};

/** A fixed order, so that two writers always lock the scope rows in the same order. */
const PROJECT_POLICY_KINDS = [NODE_TYPES_KIND, CREDENTIAL_TYPES_KIND] as const;

/** The saved policy that `PATCH .../access` returns next to the access of its types. */
export type AccessWritePolicy = Pick<
	EffectivePolicy,
	'scopeId' | 'rules' | 'defaultAction' | 'version'
> & { readonly warnings: readonly PolicyRuleWarning[] };

/** One attachment slot as the API accepts it, before the scope it belongs to is known. */
export type AttachmentInput = {
	readonly policyId: string;
	readonly priority: number;
	readonly isFloor: boolean;
};

export type ScopeAttachments = {
	readonly attachments: readonly PolicyAttachment[];
	readonly version: number;
};

/** One type's composed verdict, as `evaluateComposedTypes` reports it. */
export type ComposedTypeVerdict = ComposedVerdict & { readonly name: string };

/** One kind's counts for the project policy list. Projects without a scope row are absent. */
export type ProjectPolicyKindSummaries = {
	withoutProjectPolicy: ProjectPolicyEffectiveCounts;
	byProject: Map<string, { updatedAt: Date; summary: ProjectPolicyKindSummary }>;
};

export type AllProjectsEvaluation = {
	withoutProjectPolicy: ComposedTypeVerdict[];
	byProject: Array<{ projectId: string; verdicts: ComposedTypeVerdict[] }>;
};

/**
 * Composed verdicts plus the version of every scope that was read.
 *
 * `versions` is structurally a `PolicyVersionRef[]`, so a policy check passes it straight
 * through without this service importing the check contract.
 */
export type ComposedTypeEvaluation = {
	readonly verdicts: ComposedTypeVerdict[];
	readonly versions: Array<{ scope: NodeTypeAvailabilityScope; version: number }>;
};

type PolicyDocumentWrite = {
	readonly policy: TypeAvailabilityPolicy;
	readonly warnings: readonly PolicyRuleWarning[];
};

function rulesContainDelegate(rules: readonly PolicyRule[]): boolean {
	return rules.some((rule) => rule.action === 'delegate');
}

const DELEGATE_RULE_AT_PROJECT_SCOPE = 'A rule cannot use action "delegate" at project scope';

export const PERSONAL_PROJECT_POLICY =
	'Only a team project can have a policy. A personal project follows the instance policy.';

/**
 * `delegate` is only satisfiable at instance scope. A project write never accepts it — not in
 * a rule's `action` (already rejected by `PutProjectPolicyDto`'s schema) and not in
 * `defaultAction`, which lives on the `policy_scope` row rather than in the policy document, so
 * the DTO's rule-level check does not cover it on its own. Defense in depth: a future caller
 * reaching this service directly, not only through the project controller, still can't write an
 * unsatisfiable `delegate` on a project row.
 *
 * The composed write is not the only way rules reach a project row: `replaceAttachments` and
 * `updatePolicyDocument` guard the same invariant on their own paths.
 */
function assertNoDelegateAtProjectScope(
	projectId: string | null,
	defaultAction: PolicyAction,
	rules: readonly PolicyRule[] = [],
): void {
	if (projectId === null) return;

	if (defaultAction === 'delegate') {
		throw new UserError('defaultAction cannot be "delegate" at project scope');
	}
	if (rulesContainDelegate(rules)) {
		throw new UserError(DELEGATE_RULE_AT_PROJECT_SCOPE);
	}
}

/** Pass `kind` when one request checks the versions of several kinds. */
function scopeVersionConflict(
	expectedVersion: number,
	foundVersion: number,
	kind?: string,
): ConflictError {
	const subject = kind ? `The ${kind} policy scope` : 'Policy scope';
	return new ConflictError(
		`${subject} has changed since it was last read (expected version ${expectedVersion}, found ${foundVersion})`,
	);
}

/**
 * A credential-only node (`n8n-creds-base.<type>`) exists only in the editor. It is stored and
 * executed as `n8n-nodes-base.httpRequest`, so a node type rule on the generated name would
 * never match anything and never reach the builder. The credential type rule on `<type>` is
 * what hides that node and blocks it, so the write points there.
 */
function assertNoCredentialOnlyNodeRules(kind: string, rules: readonly PolicyRule[]): void {
	if (kind !== NODE_TYPES_KIND) return;

	for (const rule of rules) {
		if (rule.selector.kind === 'name' && isCredentialOnlyNodeType(rule.selector.value)) {
			const credentialType = getCredentialOnlyNodeCredentialType(rule.selector.value);
			throw new UserError(
				`Node type rule names the credential-only node "${rule.selector.value}", which is HTTP Request with a credential attached. Write a credential type rule on "${credentialType}" instead.`,
			);
		}
	}
}

/**
 * No loader provides the credential-only prefix, so a `package` rule on it can never match on
 * any instance. Unlike a package that is merely not installed, nothing can fix it later.
 */
function assertNoCredentialOnlyPackageRules(rules: readonly PolicyRule[]): void {
	for (const rule of rules) {
		if (rule.selector.kind === 'package' && rule.selector.value === CREDENTIAL_ONLY_NODE_PREFIX) {
			throw new UserError(
				`Package rule names "${CREDENTIAL_ONLY_NODE_PREFIX}", which no package provides. Write a credential type rule instead.`,
			);
		}
	}
}

/** Only credential types declare `extends`, so the selector means nothing for another kind. */
function assertExtendsSelectorsValid(kind: string, rules: readonly PolicyRule[]): void {
	if (kind === CREDENTIAL_TYPES_KIND) return;

	if (rules.some((rule) => rule.selector.kind === 'extends')) {
		throw new UserError('An "extends" rule is only valid in a credential type policy');
	}
}

/**
 * A name strips only one tool suffix, so a rule for `xToolTool` does not follow the rules of
 * `x`. The placement of an access write needs that, and no registry generates such a type.
 */
function assertNoNestedToolVariants(
	changes: readonly TypeAccessChange[],
	policedType: (name: string) => PolicedType,
): void {
	for (const { type } of changes) {
		const { baseName } = policedType(type);
		if (baseName !== type && policedType(baseName).baseName !== baseName) {
			throw new UserError(
				`Node type "${type}" is a tool variant of "${baseName}", which is itself a tool variant`,
			);
		}
	}
}

/** Mirrors the DTO-level check in `ReplaceAttachmentsDto`, as a defensive service-level guard. */
function assertNoDuplicateAttachmentSlots(attachments: readonly AttachmentInput[]): void {
	const seenPolicyIds = new Set<string>();
	const seenSlots = new Set<string>();

	for (const attachment of attachments) {
		if (seenPolicyIds.has(attachment.policyId)) {
			throw new UserError(`Duplicate policyId in attachment list: ${attachment.policyId}`);
		}
		seenPolicyIds.add(attachment.policyId);

		const slot = `${attachment.isFloor}:${attachment.priority}`;
		if (seenSlots.has(slot)) {
			throw new UserError(
				`Duplicate (isFloor, priority) pair in attachment list: isFloor=${attachment.isFloor}, priority=${attachment.priority}`,
			);
		}
		seenSlots.add(slot);
	}
}

/**
 * Service for node type availability policies. Every read and write is parameterized by
 * `(kind, projectId)`, where `projectId: null` means instance scope — so a later ticket can
 * reuse this same service for project scope without reshaping it.
 */
@Service()
export class TypeAvailabilityPolicyService {
	constructor(
		private readonly policyRepository: TypeAvailabilityPolicyRepository,
		private readonly scopeRepository: TypeAvailabilityPolicyScopeRepository,
		private readonly attachmentRepository: TypeAvailabilityPolicyAttachmentRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly eventService: EventService,
		private readonly snapshot: TypeAvailabilityPolicySnapshot,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly nodeTypes: NodeTypes,
		private readonly projectRepository: ProjectRepository,
	) {}

	/**
	 * Only a team project can own a scope row. A global scope passes the project scope check
	 * for any project id, so the write path checks the project type itself.
	 */
	private async assertTeamProject(projectId: string | null): Promise<void> {
		if (projectId === null) return;

		const project = await this.findExistingProject(projectId);
		if (project.type !== 'team') {
			throw new BadRequestError(PERSONAL_PROJECT_POLICY);
		}
	}

	private async findExistingProject(projectId: string) {
		const [project] = await this.projectRepository.findTypesByIds([projectId]);
		ProjectNotFoundError.isDefinedAndNotNull(project, projectId);
		return project;
	}

	/**
	 * Never creates a scope row on read — an unconfigured scope reports allow-all with
	 * version `0` rather than being materialized just because someone looked at it.
	 *
	 * Deliberately uncached. The `version` it reports is what an editor sends back as
	 * `expectedVersion`, so a stale read here would turn into a spurious write conflict.
	 * Enforcement reads go through `readEnforcedScope` instead.
	 */
	async getEffectivePolicy(
		kind: string,
		projectId: string | null,
		ctx: OperationContext = {},
	): Promise<EffectivePolicy> {
		const scope = await this.scopeRepository.findScopeByKindAndProject(kind, projectId, ctx);
		if (!scope) return unconfiguredScope(kind, projectId);

		const attachments = await this.attachmentRepository.listAttachmentsForScope(scope.id, ctx);

		return toEffectivePolicy(scope, attachments);
	}

	/**
	 * Sets the scope's default action, creating the scope on first write.
	 *
	 * On Postgres the scope row is locked for the duration of the transaction, so a racing
	 * writer blocks on the read until this one commits, then re-reads the bumped version and
	 * correctly fails the `expectedVersion` check — instead of both writers reading the same
	 * version and one silently overwriting the other's change. A first write has no row to
	 * lock; `createScopeOrConflict` covers that case.
	 */
	async setDefaultAction(
		kind: string,
		projectId: string | null,
		defaultAction: PolicyAction,
		expectedVersion: number,
		updatedBy: string,
	): Promise<TypeAvailabilityPolicyScope> {
		assertNoDelegateAtProjectScope(projectId, defaultAction);
		await this.assertTeamProject(projectId);

		const result = await this.transactionRunner.run({}, async (ctx) => {
			const scope = await this.scopeRepository.findScopeByKindAndProject(
				kind,
				projectId,
				ctx,
				true,
			);
			const currentVersion = scope?.version ?? UNCONFIGURED_VERSION;

			if (currentVersion !== expectedVersion) {
				throw scopeVersionConflict(expectedVersion, currentVersion);
			}

			if (!scope) {
				const created = await this.createScopeOrConflict(
					{ kind, projectId, defaultAction, updatedBy },
					ctx,
				);
				return { before: null, after: created };
			}

			const before = { defaultAction: scope.defaultAction, version: scope.version };
			const after =
				(await this.scopeRepository.updateDefaultAction(scope.id, defaultAction, updatedBy, ctx)) ??
				scope;

			return { before, after };
		});

		// `updateDefaultAction` leaves the version alone when nothing changed, so that an
		// env-bootstrap upsert repeated on every main during a rolling restart is a no-op.
		// Refreshing here anyway would undo that.
		if (result.before === null || result.before.version !== result.after.version) {
			await this.snapshot.refreshAfterWrite();
		}

		this.eventService.emit('node-type-policy-scope-updated', {
			updatedBy,
			kind,
			projectId,
			scopeId: result.after.id,
			before: result.before,
			after: { defaultAction: result.after.defaultAction, version: result.after.version },
		});

		return result.after;
	}

	/**
	 * `FOR UPDATE` finds nothing to lock when the scope has no row yet, so two first writes
	 * can both pass the `expectedVersion: 0` check. Insert-or-ignore lets exactly one of them
	 * create the row; the other learns it lost and reports the same conflict a stale version
	 * would, instead of a raw unique-index error.
	 */
	private async createScopeOrConflict(
		input: {
			kind: string;
			projectId: string | null;
			defaultAction: PolicyAction;
			updatedBy: string;
		},
		ctx: OperationContext,
	): Promise<TypeAvailabilityPolicyScope> {
		const { scope, created } = await this.scopeRepository.createScopeIfAbsent(input, ctx);
		if (!created) {
			throw new ConflictError(
				`Policy scope was created concurrently (expected version ${UNCONFIGURED_VERSION}, found ${scope.version})`,
			);
		}

		return scope;
	}

	/** Rejects a rule that is malformed for this kind. */
	private assertRulesValid(kind: string, rules: readonly PolicyRule[]): void {
		assertNoCredentialOnlyPackageRules(rules);
		assertNoCredentialOnlyNodeRules(kind, rules);
		assertExtendsSelectorsValid(kind, rules);
	}

	/**
	 * A rule that only names something not loaded saves, and comes back as a `notLoaded`
	 * warning. Pass `instance` for a project scope to also find allow rules it denies.
	 */
	private lintRules(
		kind: string,
		rules: readonly PolicyRule[],
		instance: EffectivePolicy | null,
	): PolicyRuleWarning[] {
		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);

		return lintPolicyRules(rules, {
			resolvePackage,
			policedType: policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials),
			isLoaded: loadedCheckFor(kind, this.nodeTypes, this.loadNodesAndCredentials),
			instance: instance
				? {
						isDenied: (type) =>
							evaluateRules(instance.rules, instance.defaultAction, type, resolvePackage).action ===
							'deny',
						typeNames: knownTypeNamesFor(kind, this.loadNodesAndCredentials),
						instanceTypeNames: instance.rules.flatMap(({ selector }) =>
							selector.kind === 'name' ? [selector.value] : [],
						),
					}
				: undefined,
		});
	}

	/**
	 * The instance policy that a project's rules are linted against. Uncached, like every admin
	 * read. Skipped for instance scope and for rules with no `allow`, which cannot be blocked.
	 * The read is outside the write transaction, so warnings can lag the instance by one concurrent write.
	 */
	private async readInstanceForLint(
		kind: string,
		projectId: string | null,
		rules: readonly PolicyRule[],
	): Promise<EffectivePolicy | null> {
		if (projectId === null || !rules.some((rule) => rule.action === 'allow')) return null;

		return await this.getEffectivePolicy(kind, null);
	}

	/**
	 * The scope's effective policy with the warnings that a save of the same rules returns now.
	 * Each read computes the warnings from the current instance policy. Nothing stores them.
	 * It does not validate the rules: a read must not reject what is stored.
	 */
	async getEffectivePolicyWithWarnings(
		kind: string,
		projectId: string | null,
	): Promise<EffectivePolicyWithWarnings> {
		const effective = await this.getEffectivePolicy(kind, projectId);
		const instance = await this.readInstanceForLint(kind, projectId, effective.rules);

		return { ...effective, warnings: this.lintRules(kind, effective.rules, instance) };
	}

	async createPolicyDocument(
		kind: string,
		rules: readonly PolicyRule[],
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<PolicyDocumentWrite> {
		this.assertRulesValid(kind, rules);
		const warnings = this.lintRules(kind, rules, null);

		const policy = await this.policyRepository.createPolicy({ kind, rules, updatedBy }, {});

		this.eventService.emit('node-type-policy-document-created', {
			updatedBy,
			kind,
			policyId: policy.id,
			origin: 'document-api',
			after: { rules: policy.rules, version: policy.version },
			loginId: loginIdOf(ctx),
		});

		return { policy, warnings };
	}

	/**
	 * Replaces a policy document's rules, guarded by optimistic concurrency: `expectedVersion`
	 * must match the document's current version, checked and written inside one transaction
	 * that (on Postgres) holds the document's row lock (see
	 * `TypeAvailabilityPolicyRepository.findByIdAndKind`).
	 *
	 * Also bumps every scope this document is attached to, in the same transaction — a scope's
	 * `version` is its clients' freshness signal for the *effective* policy, and this document's
	 * rules are part of that even though the edit never touches the scope row directly. The
	 * bump is skipped when the rules did not change, matching `updateRules`' own no-op.
	 */
	async updatePolicyDocument(
		kind: string,
		policyId: string,
		rules: readonly PolicyRule[],
		expectedVersion: number,
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<PolicyDocumentWrite> {
		this.assertRulesValid(kind, rules);
		const warnings = this.lintRules(kind, rules, null);

		const result = await this.transactionRunner.run({}, async (ctx) => {
			let scopesChanged = false;

			// Scopes before the document: `setEffectivePolicy` locks its scope and then writes
			// the document, and every path must take the two in the same order or they deadlock.
			const attachedScopeIds = await this.attachmentRepository.listScopeIdsAttachedToPolicy(
				policyId,
				ctx,
			);
			const lockedScopeIds = await this.scopeRepository.lockScopesByIds(attachedScopeIds, ctx);

			// A document attached to a project scope is part of that project's policy, so the
			// same `delegate` rejection as a direct project write applies to editing it.
			if (
				rulesContainDelegate(rules) &&
				(await this.scopeRepository.containsProjectScope(lockedScopeIds, ctx))
			) {
				throw new UserError(DELEGATE_RULE_AT_PROJECT_SCOPE);
			}

			const existing = await this.policyRepository.findByIdAndKind(policyId, kind, ctx, true);
			if (!existing) {
				throw new NotFoundError(`Policy document not found: ${policyId}`);
			}

			if (existing.version !== expectedVersion) {
				throw new ConflictError(
					`Policy document has changed since it was last read (expected version ${expectedVersion}, found ${existing.version})`,
				);
			}

			const updated = await this.policyRepository.updateRules(policyId, rules, updatedBy, ctx);
			// Defensive: the row was found above, and on Postgres it is locked, so it cannot be
			// gone here.
			if (!updated) {
				throw new NotFoundError(`Policy document not found: ${policyId}`);
			}

			if (updated.version !== existing.version) {
				// An attachment that committed between the scope read above and the document lock
				// belongs to a scope this transaction does not hold. Locking it now would be
				// document → scope, the order that deadlocks, so refuse and let the client retry.
				const locked = new Set(lockedScopeIds);
				const scopeIdsNow = await this.attachmentRepository.listScopeIdsAttachedToPolicy(
					policyId,
					ctx,
				);
				if (scopeIdsNow.some((id) => !locked.has(id))) {
					throw new ConflictError(
						'Policy document was attached to another scope while it was being updated',
					);
				}

				await this.scopeRepository.bumpVersions(lockedScopeIds, ctx);
				scopesChanged = lockedScopeIds.length > 0;
			}

			return { existing, updated, scopesChanged };
		});

		if (result.scopesChanged) await this.snapshot.refreshAfterWrite();

		this.eventService.emit('node-type-policy-document-updated', {
			updatedBy,
			kind: result.existing.kind,
			policyId,
			origin: 'document-api',
			before: { rules: result.existing.rules, version: result.existing.version },
			after: { rules: result.updated.rules, version: result.updated.version },
			loginId: loginIdOf(ctx),
		});

		return { policy: result.updated, warnings };
	}

	/**
	 * Refuses to delete a policy that is still attached to any scope — the attachment FK is
	 * `RESTRICT`, so this checks first and reports a clean count instead of letting a raw SQL
	 * constraint violation reach the caller.
	 *
	 * The check and the delete share one transaction that (on Postgres) holds the document's
	 * row lock. An attachment insert takes a key-share lock on the document it points at, so a
	 * concurrent attach waits for this transaction rather than landing between the two.
	 */
	async deletePolicyDocument(
		kind: string,
		policyId: string,
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<void> {
		const existing = await this.transactionRunner.run({}, async (ctx) => {
			const policy = await this.policyRepository.findByIdAndKind(policyId, kind, ctx, true);
			if (!policy) {
				throw new NotFoundError(`Policy document not found: ${policyId}`);
			}

			const attachedScopeIds = await this.attachmentRepository.listScopeIdsAttachedToPolicy(
				policyId,
				ctx,
			);
			if (attachedScopeIds.length > 0) {
				throw new ConflictError(
					`Cannot delete policy document: still attached to ${attachedScopeIds.length} scope(s)`,
				);
			}

			await this.policyRepository.deletePolicy(policyId, ctx);

			return policy;
		});

		this.eventService.emit('node-type-policy-document-deleted', {
			updatedBy,
			kind: existing.kind,
			policyId,
			before: { rules: existing.rules, version: existing.version },
			loginId: loginIdOf(ctx),
		});
	}

	/**
	 * Deletes a project's scope of each kind, so the project follows the instance policy again.
	 * The attached documents stay: only an explicit document delete removes a document.
	 * Both kinds go in one transaction, so a stale version of either one deletes nothing.
	 * A kind without a scope is expected at `UNCONFIGURED_VERSION`, the version a read returns.
	 */
	async deleteProjectPolicy(
		projectId: string,
		expectedVersions: { [NODE_TYPES_KIND]: number; [CREDENTIAL_TYPES_KIND]: number },
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<void> {
		const result = await this.transactionRunner.run({}, async (tx) => {
			const found: Array<{
				kind: (typeof PROJECT_POLICY_KINDS)[number];
				scope: TypeAvailabilityPolicyScope | null;
			}> = [];
			for (const kind of PROJECT_POLICY_KINDS) {
				found.push({
					kind,
					scope: await this.scopeRepository.findScopeByKindAndProject(kind, projectId, tx, true),
				});
			}

			const scopes = found.flatMap(({ scope }) => (scope ? [scope] : []));
			if (scopes.length === 0) {
				throw new NotFoundError(`Project has no policy: ${projectId}`);
			}

			for (const { kind, scope } of found) {
				const currentVersion = scope?.version ?? UNCONFIGURED_VERSION;
				if (currentVersion !== expectedVersions[kind]) {
					throw scopeVersionConflict(expectedVersions[kind], currentVersion, kind);
				}
			}

			const attachmentsByScope = await this.attachmentRepository.listAttachmentsForScopes(
				scopes.map((scope) => scope.id),
				tx,
			);

			for (const scope of scopes) {
				await this.scopeRepository.deleteScope(scope.id, tx);
			}

			return { scopes, attachmentsByScope };
		});

		await this.snapshot.refreshAfterWrite();

		for (const scope of result.scopes) {
			this.eventService.emit('node-type-policy-scope-deleted', {
				updatedBy,
				kind: scope.kind,
				projectId,
				scopeId: scope.id,
				before: {
					defaultAction: scope.defaultAction,
					version: scope.version,
					attachments: result.attachmentsByScope.get(scope.id) ?? [],
				},
				loginId: loginIdOf(ctx),
			});
		}
	}

	async getPolicyDocument(kind: string, policyId: string): Promise<TypeAvailabilityPolicy | null> {
		return await this.policyRepository.findByIdAndKind(policyId, kind, {});
	}

	async listPolicyDocuments(kind: string): Promise<TypeAvailabilityPolicy[]> {
		return await this.policyRepository.findByKind(kind, {});
	}

	/** One page of policy documents, for the public API's cursor-paginated listing. */
	async listPolicyDocumentsPage(
		kind: string,
		offset: number,
		limit: number,
	): Promise<{ items: TypeAvailabilityPolicy[]; count: number }> {
		return await this.policyRepository.findPageByKind(kind, offset, limit, {});
	}

	async getAttachments(
		kind: string,
		scopeId: string,
		ctx: OperationContext = {},
	): Promise<ScopeAttachments> {
		const scope = await this.scopeRepository.findScopeByIdAndKind(scopeId, kind, ctx);
		if (!scope) {
			throw new NotFoundError(`Policy scope not found: ${scopeId}`);
		}

		const attachments = await this.attachmentRepository.listAttachmentsForScope(scopeId, ctx);

		return { attachments: orderedAttachments(attachments), version: scope.version };
	}

	/**
	 * Replaces every attachment on one scope, keyed by `scopeId` rather than `(kind,
	 * projectId)` — a caller replacing attachments already holds a scope id from a prior
	 * `getEffectivePolicy`/`setDefaultAction` call, and a scope row is shared by both instance
	 * and project scope, so this stays reusable without resolving `(kind, projectId)` again.
	 *
	 * `kind` scopes that lookup the same way `getPolicyDocument` scopes its own id lookup: a
	 * caller authorized for one kind (e.g. `credentialTypePolicy:manage`, not
	 * `nodeTypePolicy:manage`) must not reach a scope of a different kind by id, even with an
	 * empty or same-kind-only attachment list that `assertAttachableToScope` would not catch.
	 *
	 * `expectedVersion` must match the scope's current version. The locked read, attachment
	 * replacement, and version bump share one transaction.
	 *
	 * Lock the scope before any policy row to keep the scope → policy order used by other writes.
	 */
	async replaceAttachments(
		kind: string,
		scopeId: string,
		attachments: readonly AttachmentInput[],
		expectedVersion: number,
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<ScopeAttachments> {
		assertNoDuplicateAttachmentSlots(attachments);

		const result = await this.transactionRunner.run({}, async (ctx) => {
			const scope = await this.scopeRepository.findScopeByIdAndKind(scopeId, kind, ctx, true);
			if (!scope) {
				throw new NotFoundError(`Policy scope not found: ${scopeId}`);
			}

			if (scope.version !== expectedVersion) {
				throw scopeVersionConflict(expectedVersion, scope.version);
			}

			// Attaching a document to a project scope makes its rules that project's policy, so
			// a document carrying `delegate` is rejected the same way a direct project write is.
			// The documents are read under the same row lock `updatePolicyDocument` takes, so a
			// concurrent edit cannot slip a `delegate` in between this check and the attach: one
			// of the two waits, and the loser either sees the new rules here or fails that path's
			// own "attached while updating" conflict check.
			if (scope.projectId !== null && attachments.length > 0) {
				const policies = await this.policyRepository.findManyByIds(
					attachments.map((a) => a.policyId),
					ctx,
					true,
				);
				if (policies.some((policy) => rulesContainDelegate(policy.rules))) {
					throw new UserError(DELEGATE_RULE_AT_PROJECT_SCOPE);
				}
			}

			const before = await this.attachmentRepository.listAttachmentsForScope(scopeId, ctx);

			await this.attachmentRepository.replaceAttachmentsForScope(
				scopeId,
				attachments.map((a) => ({
					policyId: a.policyId,
					priority: a.priority,
					isFloor: a.isFloor,
				})),
				ctx,
			);
			await this.scopeRepository.bumpVersion(scopeId, ctx);

			const after = await this.attachmentRepository.listAttachmentsForScope(scopeId, ctx);
			const scopeAfter = await this.scopeRepository.findScopeById(scopeId, ctx);

			return {
				kind: scope.kind,
				projectId: scope.projectId,
				before,
				after,
				versionBefore: scope.version,
				versionAfter: scopeAfter?.version ?? scope.version + 1,
			};
		});

		await this.snapshot.refreshAfterWrite();

		this.eventService.emit('node-type-policy-attachments-updated', {
			updatedBy,
			kind: result.kind,
			projectId: result.projectId,
			scopeId,
			before: { attachments: result.before, version: result.versionBefore },
			after: { attachments: result.after, version: result.versionAfter },
			loginId: loginIdOf(ctx),
		});

		return { attachments: orderedAttachments(result.after), version: result.versionAfter };
	}

	/**
	 * Composed write behind `PUT /instance` (and, later, its project-scope equivalent):
	 * atomically sets the scope's `defaultAction` and replaces the single rules document
	 * attached to it, lazily creating the scope and the document on first write.
	 *
	 * Not named in the parent ticket's guessed method list — added because the DTO for the
	 * composed endpoint carries one `version` for both facets, which can only be checked
	 * and written race-free inside one transaction. See the PR description for the tradeoff.
	 */
	async setEffectivePolicy(
		kind: string,
		projectId: string | null,
		input: { rules: readonly PolicyRule[]; defaultAction: PolicyAction },
		expectedVersion: number,
		updatedBy: string,
		ctx: OperationContext = {},
		instanceForLint?: EffectivePolicy,
	): Promise<{
		scopeId: string;
		defaultAction: PolicyAction;
		version: number;
		rules: PolicyRule[];
		warnings: readonly PolicyRuleWarning[];
		policy: EffectivePolicy;
	}> {
		assertNoDelegateAtProjectScope(projectId, input.defaultAction, input.rules);
		this.assertRulesValid(kind, input.rules);
		await this.assertTeamProject(projectId);
		const instance =
			instanceForLint ?? (await this.readInstanceForLint(kind, projectId, input.rules));
		const warnings = this.lintRules(kind, input.rules, instance);

		const result = await this.transactionRunner.run({}, async (ctx) => {
			const scope = await this.scopeRepository.findScopeByKindAndProject(
				kind,
				projectId,
				ctx,
				true,
			);
			const currentVersion = scope?.version ?? UNCONFIGURED_VERSION;

			if (currentVersion !== expectedVersion) {
				throw scopeVersionConflict(expectedVersion, currentVersion);
			}

			const scopeBefore = scope
				? { defaultAction: scope.defaultAction, version: scope.version }
				: null;

			const existingAttachments = scope
				? await this.attachmentRepository.listAttachmentsForScope(scope.id, ctx)
				: [];

			// This write edits the scope's single document in place. It refuses when that would
			// reach further than the scope itself: several attachments (editing only the first
			// would silently leave the rest in force), or a document also attached elsewhere
			// (editing it would change every other scope that uses it — at project scope, that
			// would let a project admin rewrite the instance policy). Both states can only be
			// produced through the instance-only attachment management, so the same admin can
			// undo them there. Checked before any write, so a refusal leaves nothing to roll back.
			if (existingAttachments.length > 1) {
				throw new ConflictError(
					`Cannot replace the policy of a scope with ${existingAttachments.length} attached documents; manage its attachments instead`,
				);
			}

			const existingDocumentId = existingAttachments[0]?.policyId ?? null;

			// Lock the document before checking who else uses it: an attach elsewhere key-shares
			// the document row, so it waits for this transaction (or this one waits for it) and
			// the check below cannot be overtaken between reading the attachments and the edit.
			// Scope first, then document — the order every write path keeps.
			const existingDocument = existingDocumentId
				? await this.policyRepository.findByIdAndKind(existingDocumentId, kind, ctx, true)
				: null;

			// Second line of defense: `assertAttachableToScope` already refuses to attach across
			// kinds, so a miss here means the rest of the write would edit a foreign document.
			if (existingDocumentId && !existingDocument) {
				throw new NotFoundError(`Policy document not found: ${existingDocumentId}`);
			}

			if (scope && existingDocumentId) {
				const attachedScopeIds = await this.attachmentRepository.listScopeIdsAttachedToPolicy(
					existingDocumentId,
					ctx,
				);
				if (attachedScopeIds.some((id) => id !== scope.id)) {
					throw new ConflictError(
						'Cannot replace a policy document that is attached to other scopes; manage its attachments instead',
					);
				}
			}

			const scopeCreated = scope === null;
			const defaultActionChanged = scope !== null && scope.defaultAction !== input.defaultAction;

			const scopeId = scope
				? scope.id
				: (
						await this.createScopeOrConflict(
							{ kind, projectId, defaultAction: input.defaultAction, updatedBy },
							ctx,
						)
					).id;

			if (defaultActionChanged) {
				await this.scopeRepository.updateDefaultAction(
					scopeId,
					input.defaultAction,
					updatedBy,
					ctx,
				);
			}

			let documentBefore: { rules: readonly PolicyRule[]; version: number } | null = null;
			let documentAfter: { rules: readonly PolicyRule[]; version: number };
			let documentCreated: boolean;
			let policyId: string;
			let attachmentAfter: PolicyAttachment;

			if (existingDocument) {
				documentBefore = { rules: existingDocument.rules, version: existingDocument.version };

				const updated = await this.policyRepository.updateRules(
					existingDocument.id,
					input.rules,
					updatedBy,
					ctx,
				);
				// Defensive: the row was read under a lock above, so it cannot be gone here.
				if (!updated) {
					throw new NotFoundError(`Policy document not found: ${existingDocument.id}`);
				}

				documentAfter = { rules: updated.rules, version: updated.version };
				documentCreated = false;
				policyId = existingDocument.id;
				attachmentAfter = { ...existingAttachments[0], rules: updated.rules };
			} else {
				const created = await this.policyRepository.createPolicy(
					{ kind, rules: input.rules, updatedBy },
					ctx,
				);
				documentAfter = { rules: created.rules, version: created.version };
				documentCreated = true;
				policyId = created.id;

				const attachment = { policyId, priority: 0, isFloor: false };
				await this.attachmentRepository.replaceAttachmentsForScope(scopeId, [attachment], ctx);
				attachmentAfter = { ...attachment, rules: created.rules };
			}

			// One accepted write moves the version by exactly one. The insert and
			// `updateDefaultAction` each move it already, so bump here only when neither ran —
			// a document-only edit still changes what the scope enforces and must move it too.
			if (!scopeCreated && !defaultActionChanged) {
				await this.scopeRepository.bumpVersion(scopeId, ctx);
			}

			const scopeAfterRow = await this.scopeRepository.findScopeById(scopeId, ctx);
			const scopeAfter = {
				defaultAction: scopeAfterRow?.defaultAction ?? input.defaultAction,
				version: scopeAfterRow?.version ?? currentVersion + 1,
			};

			return {
				scopeId,
				scopeBefore,
				scopeAfter,
				documentBefore,
				documentAfter,
				documentCreated,
				policyId,
				policyAfter: toEffectivePolicy({ id: scopeId, kind, projectId, ...scopeAfter }, [
					attachmentAfter,
				]),
			};
		});

		// This path always moves the scope's version, so it always refreshes.
		await this.snapshot.refreshAfterWrite();

		this.eventService.emit('node-type-policy-scope-updated', {
			updatedBy,
			kind,
			projectId,
			scopeId: result.scopeId,
			before: result.scopeBefore,
			after: result.scopeAfter,
			loginId: loginIdOf(ctx),
		});

		if (result.documentCreated) {
			this.eventService.emit('node-type-policy-document-created', {
				updatedBy,
				kind,
				policyId: result.policyId,
				origin: 'composed-save',
				after: result.documentAfter,
				loginId: loginIdOf(ctx),
			});
		} else {
			this.eventService.emit('node-type-policy-document-updated', {
				updatedBy,
				kind,
				policyId: result.policyId,
				origin: 'composed-save',
				before: result.documentBefore ?? { rules: [], version: UNCONFIGURED_VERSION },
				after: result.documentAfter,
				loginId: loginIdOf(ctx),
			});
		}

		this.eventService.emit('node-type-policy-saved', {
			updatedBy,
			kind,
			projectId,
			scopeId: result.scopeId,
			before: result.scopeBefore,
			after: result.scopeAfter,
			rulesBefore: result.documentBefore?.rules ?? null,
			rulesAfter: result.documentAfter.rules,
			...countWarningsByKind(warnings),
		});

		return {
			scopeId: result.scopeId,
			defaultAction: result.scopeAfter.defaultAction,
			version: result.scopeAfter.version,
			rules: [...result.documentAfter.rules],
			warnings,
			policy: result.policyAfter,
		};
	}

	/**
	 * The read takes no lock: `setEffectivePolicy` checks `expectedVersion` again under the scope
	 * lock, so a write that lands in between fails with a conflict instead of being overwritten.
	 */
	async setTypeAccess(
		kind: string,
		projectId: string | null,
		changes: readonly TypeAccessChange[],
		expectedVersion: number,
		updatedBy: string,
	) {
		// Checked here too, because a change that leaves the rules as they are returns without a write.
		await this.assertTeamProject(projectId);
		const [effective, instance] = await Promise.all([
			this.getEffectivePolicy(kind, projectId),
			projectId === null ? null : this.getEffectivePolicy(kind, null),
		]);
		if (effective.version !== expectedVersion) {
			throw scopeVersionConflict(expectedVersion, effective.version);
		}

		const policedType = policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials);
		assertNoNestedToolVariants(changes, policedType);

		const resolvers = {
			resolvePackage: packageResolverFor(kind, this.loadNodesAndCredentials),
			policedType,
			newRuleId: generateNanoId,
		};
		const rules =
			instance === null
				? applyAccessChanges(effective, changes, resolvers)
				: applyProjectAccessChanges(effective, instance, changes, resolvers);

		// A write moves the version, which fails the next write of every admin who read the old one.
		if (isDeepStrictEqual(rules, effective.rules)) {
			this.assertRulesValid(kind, rules);

			return {
				scopeId: effective.scopeId,
				defaultAction: effective.defaultAction,
				version: effective.version,
				rules,
				warnings: this.lintRules(kind, rules, instance),
				policy: effective,
			};
		}

		return await this.setEffectivePolicy(
			kind,
			projectId,
			{ rules, defaultAction: effective.defaultAction },
			expectedVersion,
			updatedBy,
			{},
			instance ?? undefined,
		);
	}

	/**
	 * Gives a team project its own policy for each kind that has none, in one transaction. Each new
	 * scope has no rules and `defaultAction: 'allow'`, so the project still follows the instance
	 * policy. Does not call `setEffectivePolicy` once for each kind, because each of those calls
	 * commits on its own and can leave half a policy.
	 */
	async createProjectPolicy(
		projectId: string,
		updatedBy: string,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.assertTeamProject(projectId);

		const created = await this.transactionRunner.run({}, async (tx) => {
			const scopes: TypeAvailabilityPolicyScope[] = [];
			for (const kind of PROJECT_POLICY_KINDS) {
				const { scope, created: isNew } = await this.scopeRepository.createScopeIfAbsent(
					{ kind, projectId, defaultAction: 'allow', updatedBy },
					tx,
				);
				if (isNew) scopes.push(scope);
			}

			if (scopes.length === 0) {
				throw new ConflictError('Project already has a policy for node types and credential types');
			}

			return scopes;
		});

		await this.snapshot.refreshAfterWrite();

		for (const scope of created) {
			const after = { defaultAction: scope.defaultAction, version: scope.version };

			this.eventService.emit('node-type-policy-scope-updated', {
				updatedBy,
				kind: scope.kind,
				projectId,
				scopeId: scope.id,
				before: null,
				after,
				loginId: loginIdOf(ctx),
			});

			this.eventService.emit('node-type-policy-saved', {
				updatedBy,
				kind: scope.kind,
				projectId,
				scopeId: scope.id,
				before: null,
				after,
				rulesBefore: null,
				rulesAfter: [],
				shadowWarningCount: 0,
				notLoadedWarningCount: 0,
				blockedByInstanceWarningCount: 0,
				origin: 'add-project-policy',
			});
		}
	}

	/**
	 * What the instance policy alone decides for each type, evaluated against one read so that
	 * `version` matches the verdicts. Uncached for the reason on `getEffectivePolicy`.
	 */
	async getInstanceAccess(
		kind: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (types) => types,
	): Promise<InstanceTypeAccessResponse> {
		const effective = await this.getEffectivePolicy(kind, null);

		return this.instanceAccessOf(kind, effective, typeNames, listTypes);
	}

	/**
	 * `setTypeAccess` on the instance policy, plus the access of each type under the version that
	 * the write left. The access comes from what was written, not from a new read, which can return
	 * a newer version of another admin.
	 */
	async setInstanceTypeAccess(
		kind: string,
		changes: readonly TypeAccessChange[],
		expectedVersion: number,
		updatedBy: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (types) => types,
	) {
		const { policy, ...result } = await this.setTypeAccess(
			kind,
			null,
			changes,
			expectedVersion,
			updatedBy,
		);

		return { ...result, access: this.instanceAccessOf(kind, policy, typeNames, listTypes) };
	}

	private instanceAccessOf(
		kind: string,
		instance: EffectivePolicy,
		typeNames: readonly string[],
		listTypes: ListTypes,
	): InstanceTypeAccessResponse {
		const readInstanceAccess = this.instanceAccessReader(kind);

		return {
			scopeId: instance.scopeId,
			version: instance.version,
			defaultAction: instance.defaultAction,
			types: listTypes(
				typeNames.map((name) => readInstanceAccess(instance, name)),
				instance.rules,
			),
		};
	}

	/** The instance policy alone, before any project composes with it: may be `delegate`. */
	private instanceAccessReader(kind: string) {
		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);
		const policedType = policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials);

		return (instance: EffectivePolicy, name: string): InstanceTypeAccess => {
			const { action, matchedRuleId } = evaluateRules(
				instance.rules,
				instance.defaultAction,
				policedType(name),
				resolvePackage,
			);

			return { name, access: action, matchedRuleId };
		};
	}

	/**
	 * The access of one type in every team project, plus the instance access. Reads what
	 * enforcement reads (the snapshot once loaded), so the result matches what n8n enforces,
	 * except for `UNPOLICED_NODE_TYPES`, which this read still decides.
	 * Team projects without a project scope get the result of an unconfigured project scope.
	 * Throws `NotFoundError` when no loaded type of `kind` has this name.
	 */
	async getTypeProjectAccess(kind: string, name: string): Promise<TypeProjectAccessResponse> {
		const isLoaded = loadedCheckFor(kind, this.nodeTypes, this.loadNodesAndCredentials);
		if (!isLoaded({ kind: 'name', value: name })) {
			throw new NotFoundError(`Unknown type "${name}"`);
		}

		const [{ instance, withoutProjectPolicy, byProject }, teamProjectIds] = await Promise.all([
			this.composeForAllProjects(kind, [name]),
			this.projectRepository.findTeamProjectIds(),
		]);
		// One type was composed, so each verdict list holds one verdict.
		const [unconfigured] = withoutProjectPolicy;
		const verdictOf = new Map(
			byProject.map(({ projectId, verdicts: [verdict] }) => [projectId, verdict]),
		);

		// Iterating team project IDs drops a deleted project that the snapshot still holds.
		return {
			instance: this.instanceAccessReader(kind)(instance, name),
			projects: teamProjectIds.map((projectId) =>
				toTeamProjectTypeAccess(projectId, verdictOf.get(projectId) ?? unconfigured),
			),
		};
	}

	/**
	 * What the instance and project policies decide together for each type in one project, and
	 * which scope decides it, evaluated against one read of each scope so that the versions match
	 * the verdicts. Uncached for the reason on `getEffectivePolicy`.
	 *
	 * A type has a row when `listTypes` lists it for the instance policy alone or for the project
	 * policy alone, so a project rule on a hidden type or a tool variant keeps a row to undo it.
	 *
	 * A personal project gets the instance rows, like `getEffectivePolicy`, not the write error.
	 */
	async getProjectAccess(
		kind: string,
		projectId: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (types) => types,
	): Promise<ProjectTypeAccessResponse> {
		await this.findExistingProject(projectId);

		const [instance, project] = await Promise.all([
			this.getEffectivePolicy(kind, null),
			this.getEffectivePolicy(kind, projectId),
		]);

		return this.projectAccessOf(kind, instance, project, typeNames, listTypes);
	}

	async setProjectTypeAccess(
		kind: string,
		projectId: string,
		changes: readonly TypeAccessChange[],
		expectedVersion: number,
		updatedBy: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (types) => types,
	) {
		// Read before the write, so that a failed read does not report an error for a saved change.
		const instance = await this.getEffectivePolicy(kind, null);
		const { policy, ...result } = await this.setTypeAccess(
			kind,
			projectId,
			changes,
			expectedVersion,
			updatedBy,
		);

		return {
			...result,
			access: this.projectAccessOf(kind, instance, policy, typeNames, listTypes),
		};
	}

	/** Each scope is listed with its own rules, because rule ids are unique only in one scope. */
	private projectAccessOf(
		kind: string,
		instance: EffectivePolicy,
		project: EffectivePolicy,
		typeNames: readonly string[],
		listTypes: ListTypes,
	): ProjectTypeAccessResponse {
		const composeVerdicts = this.verdictComposer(kind, typeNames);
		const listedFor = (scope: EffectivePolicy) =>
			listTypes(composeVerdicts(scope, unconfiguredScope(kind, null)), scope.rules).map(
				(verdict) => verdict.name,
			);
		const listed = new Set([...listedFor(instance), ...listedFor(project)]);
		const verdicts = this.verdictComposer(
			kind,
			typeNames.filter((name) => listed.has(name)),
		)(instance, project);
		const policedType = policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials);
		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);
		const readInstanceAccess = this.instanceAccessReader(kind);

		return {
			instanceVersion: instance.version,
			projectVersion: project.version,
			types: verdicts.map(({ name, action, scope, matchedRuleId, optInAvailable }) => ({
				name,
				access: action,
				scope,
				matchedRuleId,
				optInAvailable,
				blockedAllow: isProjectAllowBlocked(instance, project, policedType(name), resolvePackage),
				instanceAccess: readInstanceAccess(instance, name).access,
			})),
		};
	}

	/**
	 * Composes the instance and project verdicts for one type, per `evaluateComposedType`.
	 */
	async evaluateComposedType(
		kind: string,
		projectId: string,
		typeName: string,
	): Promise<ComposedVerdict> {
		const { instance, project } = await this.readComposedScopes(kind, projectId);

		return evaluateComposedType(
			instance,
			project,
			policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials)(typeName),
			packageResolverFor(kind, this.loadNodesAndCredentials),
		);
	}

	/**
	 * Composes the verdict for many types against one project, reading each scope once and
	 * evaluating in memory. There is no materialized effective set — recomputing every loaded
	 * type against a realistic rule list is cheaper than keeping a cached one fresh.
	 */
	async evaluateComposedTypes(
		kind: string,
		projectId: string,
		typeNames: readonly string[],
	): Promise<ComposedTypeVerdict[]> {
		const { verdicts } = await this.evaluateComposedTypesFor(kind, projectId, typeNames);

		return verdicts;
	}

	/**
	 * The availability of every known type of the kind in one project, as the builder reads it,
	 * except `UNPOLICED_NODE_TYPES`.
	 * Reads the known-types registries, not the type descriptions: those are released from memory
	 * after startup, and availability needs nothing but the names.
	 */
	async availabilityFor(kind: string, projectId: string): Promise<NodeTypeAvailability[]> {
		const typeNames = knownTypeNamesFor(kind, this.loadNodesAndCredentials);
		const verdicts = await this.evaluateComposedTypes(kind, projectId, typeNames);

		return verdicts.map(toAvailabilityEntry);
	}

	/**
	 * Same composition as `evaluateComposedTypes`, plus the versions of the scopes it read, for
	 * a caller that has to report which policy decided — a policy check writing
	 * `policyVersions` on its result.
	 *
	 * `projectId: null` means no project scope applies. The instance scope still decides, so an
	 * instance `deny` denies and an unsatisfied instance `delegate` denies: a context with no
	 * project has nowhere to opt in.
	 */
	async evaluateComposedTypesFor(
		kind: string,
		projectId: string | null,
		typeNames: readonly string[],
	): Promise<ComposedTypeEvaluation> {
		const { instance, project } = await this.readComposedScopes(kind, projectId);

		return {
			verdicts: this.verdictComposer(kind, this.policedNames(kind, typeNames))(instance, project),
			versions: [
				{ scope: 'instance', version: instance.version },
				...(projectId === null ? [] : [{ scope: 'project' as const, version: project.version }]),
			],
		};
	}

	/** Every configured project at once. Before the snapshot loads, bulk reads keep the pool free. */
	async evaluateComposedTypesForAllProjects(
		kind: string,
		typeNames: readonly string[],
	): Promise<AllProjectsEvaluation> {
		return await this.composeForAllProjects(kind, this.policedNames(kind, typeNames));
	}

	/** Admin reads skip this: they list every type, and `getTypeProjectAccess` reads by position. */
	private policedNames(kind: string, typeNames: readonly string[]): readonly string[] {
		if (kind !== NODE_TYPES_KIND) return typeNames;

		return typeNames.filter((name) => !UNPOLICED_NODE_TYPES.has(name));
	}

	/** `evaluateComposedTypesForAllProjects`, plus the instance scope it composed with. */
	private async composeForAllProjects(
		kind: string,
		typeNames: readonly string[],
	): Promise<AllProjectsEvaluation & { instance: EffectivePolicy }> {
		const [instance, projects] = await Promise.all([
			this.readEnforcedScope(kind, null),
			this.snapshot.projectScopes(kind) ?? this.readProjectScopes(kind),
		]);
		const composeVerdicts = this.verdictComposer(kind, typeNames);

		return {
			instance,
			withoutProjectPolicy: composeVerdicts(instance, unconfiguredScope(kind, null)),
			byProject: projects.map((project) => ({
				projectId: project.projectId,
				verdicts: composeVerdicts(instance, project),
			})),
		};
	}

	private verdictComposer(kind: string, typeNames: readonly string[]) {
		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);
		const types = typeNames.map(policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials));

		return (instance: EffectivePolicy, project: EffectivePolicy): ComposedTypeVerdict[] =>
			types.map((type) => ({
				name: type.name,
				...evaluateComposedType(instance, project, type, resolvePackage),
			}));
	}

	/** With no project, nothing is read for it: an unconfigured project scope is allow-all. */
	private async readComposedScopes(
		kind: string,
		projectId: string | null,
	): Promise<{ instance: EffectivePolicy; project: EffectivePolicy }> {
		const [instance, project] = await Promise.all([
			this.readEnforcedScope(kind, null),
			projectId === null ? unconfiguredScope(kind, null) : this.readEnforcedScope(kind, projectId),
		]);

		return { instance, project };
	}

	/**
	 * The snapshot once it has loaded, so a decision under a 250 ms deadline does no I/O. Before
	 * that, the database, which the caller's deadline still bounds.
	 */
	private async readEnforcedScope(
		kind: string,
		projectId: string | null,
	): Promise<EffectivePolicy> {
		return this.snapshot.read(kind, projectId) ?? (await this.getEffectivePolicy(kind, projectId));
	}

	/**
	 * Counts for the project policy list. Reads the database, not the snapshot, so the counts and
	 * `updatedAt` come from one source. `listTypes` picks the types to count from the verdicts of a
	 * project without a policy. `projectId` limits `byProject` to that one project.
	 */
	async summarizeProjectPolicies(
		kind: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (verdicts) => verdicts,
		projectId?: string,
	): Promise<ProjectPolicyKindSummaries> {
		const {
			instance,
			projects,
			listed: withoutProjectPolicy,
		} = await this.readListedPolicies(kind, typeNames, listTypes, projectId);
		const composeVerdicts = this.verdictComposer(
			kind,
			withoutProjectPolicy.map((verdict) => verdict.name),
		);

		const effectiveCounts = (verdicts: readonly ComposedTypeVerdict[]) => {
			const allowed = verdicts.filter((verdict) => verdict.action === 'allow').length;
			return { allowed, restricted: verdicts.length - allowed };
		};

		return {
			withoutProjectPolicy: effectiveCounts(withoutProjectPolicy),
			byProject: new Map(
				projects.map((project) => {
					// Same type order as `withoutProjectPolicy`, so index `i` names the same type. Only a
					// satisfied `delegate` turns a deny into an allow.
					const verdicts = composeVerdicts(instance, project);
					let restricted = 0;
					let optedIn = 0;
					verdicts.forEach((verdict, i) => {
						const before = withoutProjectPolicy[i].action;
						if (before === 'allow' && verdict.action === 'deny') restricted++;
						if (before === 'deny' && verdict.action === 'allow') optedIn++;
					});

					return [
						project.projectId,
						{
							updatedAt: project.updatedAt,
							summary: {
								restricted,
								optedIn,
								effective: effectiveCounts(verdicts),
								version: project.version,
							},
						},
					];
				}),
			),
		};
	}

	/**
	 * For each listed type, the team projects whose own policy restricts it or opts in to it. A
	 * restriction ignores the instance policy, and an opt-in needs an instance `delegate`. See the
	 * README for why. Reads the database, not the snapshot, so a project policy shows right after
	 * it is saved.
	 */
	async getProjectPoliciesByType(
		kind: string,
		typeNames: readonly string[],
		listTypes: ListTypes = (verdicts) => verdicts,
	): Promise<TypeProjectPoliciesResponse> {
		const [{ projects, listed }, allTeamProjects] = await Promise.all([
			this.readListedPolicies(kind, typeNames, listTypes),
			this.projectRepository.findTeamProjects(),
		]);
		const teamProjects = allTeamProjects.sort(
			(a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
		);
		const result: TypeProjectPoliciesResponse = {
			projects: Object.fromEntries(
				teamProjects.map(({ id, name, icon }) => [id, { projectId: id, name, icon }]),
			),
			types: {},
		};

		const scopeByProjectId = new Map(projects.map((scope) => [scope.projectId, scope]));
		// A scope with no rules and an allow default can neither restrict nor opt in.
		const teamScopes = teamProjects.flatMap(({ id }) => {
			const scope = scopeByProjectId.get(id);
			const decides = scope && (scope.rules.length > 0 || scope.defaultAction !== 'allow');
			return decides ? [{ scope, projectId: id }] : [];
		});
		if (teamScopes.length === 0) return result;

		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);
		const policedType = policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials);

		// `optInAvailable` on the verdict without a project policy means the instance delegates.
		for (const { name, optInAvailable } of listed) {
			const type = policedType(name);
			const restrictedBy: string[] = [];
			const optedInBy: string[] = [];

			for (const { scope, projectId } of teamScopes) {
				const { action, matchedRuleId } = evaluateRules(
					scope.rules,
					scope.defaultAction,
					type,
					resolvePackage,
				);
				// Like enforcement, treat any verdict but `allow` as a restriction.
				if (action !== 'allow') restrictedBy.push(projectId);
				else if (optInAvailable && matchedRuleId !== null) optedInBy.push(projectId);
			}

			if (restrictedBy.length > 0 || optedInBy.length > 0) {
				result.types[name] = { restrictedBy, optedInBy };
			}
		}

		return result;
	}

	/**
	 * The instance policy, the project scopes, and the types an admin page lists: `listTypes` picks
	 * them from the verdicts of a project without a policy. `projectId` limits `projects` to that
	 * one project.
	 */
	private async readListedPolicies(
		kind: string,
		typeNames: readonly string[],
		listTypes: ListTypes,
		projectId?: string,
	) {
		const [instance, projects] = await Promise.all([
			this.getEffectivePolicy(kind, null),
			this.readProjectScopes(kind, projectId),
		]);

		const listed = listTypes(
			this.verdictComposer(kind, typeNames)(instance, unconfiguredScope(kind, null)),
			instance.rules,
		);

		return { instance, projects, listed };
	}

	private async readProjectScopes(
		kind: string,
		projectId?: string,
	): Promise<Array<ProjectEffectivePolicy & { updatedAt: Date }>> {
		const scopes = await this.scopeRepository.findProjectScopes(kind, {}, projectId);
		const attachmentsByScope = await this.attachmentRepository.listAttachmentsForScopes(
			scopes.map((scope) => scope.id),
			{},
		);

		return scopes.map((scope) => ({
			...toEffectivePolicy(scope, attachmentsByScope.get(scope.id) ?? []),
			projectId: scope.projectId,
			updatedAt: scope.updatedAt,
		}));
	}
}
