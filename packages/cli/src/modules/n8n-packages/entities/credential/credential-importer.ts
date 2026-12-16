import type { SerializedCredential } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { CredentialsFinderService, EventService, loginIdOf } from '@n8n/backend-services';
import type { CredentialsEntity, OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError, UnprocessableRequestError, UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { CredentialDataError } from 'n8n-core';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
import { EnterpriseCredentialsService } from '@/credentials/credentials.service.ee';
import { CredentialTypes } from '@/credential-types';
import { getExternalSecretExpressionPaths } from '@/credentials/external-secrets.utils';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { userHasScopes } from '@/permissions.ee/check-access';

import {
	credentialDiffers,
	credentialOwnerProjectId,
	isUpdateCandidate,
	mergeIntoStored,
	plannedCredentialUpdates,
} from './credential-conflict-policy';
import { keepConfirmedCredentialData } from './credential-display-controllers';
import { keepExpressionValues } from './credential-export-policy';
import { CredentialMatcherFactory } from './credential-matcher-factory';
import {
	canStayUnresolved,
	credentialBlockingFailures,
	credentialMissingModeUsesPackageData,
	credentialsToStub,
} from './credential-missing-mode';
import { resolveCredentialProperties } from './credential-shareable-values';
import type {
	CredentialBindResult,
	CredentialBindingRequest,
	CredentialImportPlan,
	CredentialMatch,
	CredentialResolution,
	CredentialResolutionFailure,
	CredentialUpdateCandidate,
	PlacedCredentialRequirement,
	SelectedCredentialPlan,
} from './credential.types';
import type { ImportBindingMap, ImportContext } from '../../n8n-packages.types';
import { mergeRequirementConsumers } from '../../spec/requirement-consumers';

@Service()
export class CredentialImporter {
	constructor(
		private readonly credentialMatcherFactory: CredentialMatcherFactory,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly eventService: EventService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
		private readonly credentialTypes: CredentialTypes,
		private readonly enterpriseCredentialsService: EnterpriseCredentialsService,
		private readonly licenseState: LicenseState,
	) {}

	/**
	 * Resolves which target-project credentials the package's references map to.
	 * Read-only: returns matched `successes` and unresolved `failures` without
	 * acting on the failures. Mirrors the workflow side's `plan`. Unless the conflict
	 * policy is `keep-existing`, also finds the matches the policy can update.
	 */
	async plan(
		context: ImportContext,
		request: CredentialBindingRequest,
	): Promise<CredentialImportPlan> {
		const resolution = await this.withExistingIdsMarked(
			request,
			await this.withoutAllowedUnresolved(
				request,
				await this.credentialMatcherFactory
					.getMatcher(request.matchingMode)
					.match(request.requirements, {
						projectId: context.projectId,
						user: context.user,
						credentialBindings: request.credentialBindings,
						excludePersonalRoute: request.personalRoute === 'exclude',
					}),
			),
		);
		const stubIds = new Map(
			credentialsToStub(request.missingMode, resolution).map(({ sourceId }) => [
				sourceId,
				request.matchingMode === 'id-only' ? sourceId : generateNanoId(),
			]),
		);

		const { selected, forbidden: selectedForbidden } = await this.planSelected(context, request);
		if (request.conflictPolicy === 'keep-existing') {
			return {
				...resolution,
				stubIds,
				candidates: [],
				updates: [],
				forbidden: selectedForbidden,
				selected,
			};
		}

		const planned = await this.planUpdates(context.user, request, resolution);
		return {
			...resolution,
			stubIds,
			...planned,
			forbidden: [...planned.forbidden, ...selectedForbidden],
			selected,
		};
	}

	/**
	 * Plans the selected credentials. One that the project owns gets the package name, description
	 * and expressions. Secrets and settings stay. A missing one is not created.
	 */
	private async planSelected(
		context: ImportContext,
		request: CredentialBindingRequest,
	): Promise<{ selected: SelectedCredentialPlan; forbidden: CredentialMatch[] }> {
		const selected: SelectedCredentialPlan = { missing: [], updates: [], unchanged: [] };
		const forbidden: CredentialMatch[] = [];
		const requested = request.selectedCredentials ?? [];
		if (requested.length === 0) return { selected, forbidden };

		const requestedIds = [...new Set(requested.map(({ id }) => id))];
		const credentials = await this.credentialsFinder.findProjectCredentialsByIds(requestedIds, {
			includeSharedProject: true,
		});
		const destinations = new Map(credentials.map((credential) => [credential.id, credential]));
		const ids = [...destinations.keys()];
		const [updatable, readable] =
			ids.length > 0
				? await Promise.all([
						this.credentialsFinder.findCredentialIdsWithScopeForUser(ids, context.user, [
							'credential:update',
						]),
						this.credentialsFinder.findCredentialIdsWithScopeForUser(ids, context.user, [
							'credential:read',
						]),
					])
				: [new Set<string>(), new Set<string>()];

		for (const packageCredential of requested) {
			const { id, name, description } = packageCredential;
			const destination = destinations.get(id);
			if (!destination) {
				selected.missing.push(id);
				continue;
			}
			if (!isUpdateCandidate(destination, { projectIds: new Set([context.projectId]) })) {
				selected.unchanged.push(id);
				continue;
			}
			if (!readable.has(id)) {
				// Hide the stored name when the user cannot read the credential.
				forbidden.push({ sourceId: id, targetId: id, targetName: name, usedBy: [] });
				continue;
			}

			const expressions =
				packageCredential.data !== undefined && packageCredential.type === destination.type
					? keepExpressionValues(packageCredential.data)
					: undefined;

			if (!updatable.has(id)) {
				// Without update scope, do not decrypt: expressions cannot be compared.
				const plainDiffers =
					destination.name !== name ||
					(description !== undefined && (destination.description ?? null) !== description);
				const hasExpressions = expressions !== undefined && Object.keys(expressions).length > 0;
				if (plainDiffers || hasExpressions) {
					forbidden.push({ sourceId: id, targetId: id, targetName: destination.name, usedBy: [] });
				} else {
					selected.unchanged.push(id);
				}
				continue;
			}

			const differs = credentialDiffers(
				{
					name: destination.name,
					description: destination.description,
					data: await this.readStoredData(destination),
				},
				{ ...packageCredential, data: expressions },
			);
			if (!differs) {
				selected.unchanged.push(id);
				continue;
			}

			selected.updates.push({
				sourceId: id,
				targetId: id,
				targetName: destination.name,
				targetType: destination.type,
				ownerProjectId: context.projectId,
				name,
				usedBy: [],
				...(expressions !== undefined ? { data: expressions } : {}),
				...(description !== undefined ? { description } : {}),
			});
		}

		return { selected, forbidden };
	}

	/**
	 * Leaves out the failures of the credentials that the request lets stay unresolved, so that
	 * they block nothing and the import creates nothing for them. Only a credential that this
	 * instance does not hold qualifies. A reference to a credential that exists, and that the
	 * project cannot use, still blocks. A credential that the matcher found stays matched.
	 */
	private async withoutAllowedUnresolved(
		request: CredentialBindingRequest,
		resolution: CredentialResolution,
	): Promise<CredentialResolution> {
		const candidates = resolution.failures.filter((failure) =>
			canStayUnresolved(failure, request.allowUnresolvedIds),
		);
		if (candidates.length === 0) return resolution;

		// Not limited to what the user can read: the answer decides a write, and it is not reported.
		const onInstance = await this.credentialsService.findUsageScopes(
			candidates.map(({ sourceId }) => sourceId),
		);
		const allowed = new Set(candidates.filter(({ sourceId }) => !onInstance.has(sourceId)));
		return {
			...resolution,
			failures: resolution.failures.filter((failure) => !allowed.has(failure)),
		};
	}

	/**
	 * Under `id-only`, a created credential gets the source id. This method marks each `not_found`
	 * failure whose id is already on the instance. The mark blocks the import before the first
	 * write. The matcher gives the reason only to a user who can read all credentials. Thus this
	 * lookup runs for each user. The import never reports the mark.
	 */
	private async withExistingIdsMarked(
		request: CredentialBindingRequest,
		resolution: CredentialResolution,
	): Promise<CredentialResolution> {
		if (request.matchingMode !== 'id-only') return resolution;
		const candidates = credentialsToStub(request.missingMode, resolution);
		if (candidates.length === 0) return resolution;

		const onInstance = await this.credentialsService.findUsageScopes(
			candidates.map(({ sourceId }) => sourceId),
		);
		if (onInstance.size === 0) return resolution;
		return {
			...resolution,
			failures: resolution.failures.map((failure) =>
				failure.kind === 'not_found' && onInstance.has(failure.sourceId)
					? { ...failure, existsOnInstance: true }
					: failure,
			),
		};
	}

	/**
	 * Compares each matched credential in the update scope that has a package file with its
	 * stored state. A match the user cannot update is not read. It is `forbidden` unless the
	 * package would leave it unchanged.
	 * Decrypted values stay in this method: the plan keeps only ids and the package payload.
	 */
	private async planUpdates(
		user: User,
		request: CredentialBindingRequest,
		resolution: CredentialResolution,
	): Promise<Pick<CredentialImportPlan, 'candidates' | 'updates' | 'forbidden'>> {
		const requirementsById = new Map(
			(request.requirements ?? []).map((requirement) => [requirement.id, requirement]),
		);
		const destinations = new Map<string, CredentialsEntity | null>();
		const inScope: Array<{
			match: CredentialMatch;
			packageCredential: SerializedCredential;
			destination: CredentialsEntity;
			ownerProjectId: string;
		}> = [];

		for (const [sourceId, targetId] of resolution.successes) {
			// No file means the exporting user could not read the credential: bind only.
			const packageCredential = request.packageCredentials?.get(sourceId);
			if (packageCredential === undefined) continue;

			if (!destinations.has(targetId)) {
				destinations.set(
					targetId,
					await this.credentialsFinder.findById(targetId, { includeSharedProject: true }),
				);
			}
			const destination = destinations.get(targetId);
			if (!destination || !isUpdateCandidate(destination, request.updateScope)) continue;
			const ownerProjectId = credentialOwnerProjectId(destination);
			if (ownerProjectId === undefined) continue;

			inScope.push({
				match: {
					sourceId,
					targetId,
					targetName: destination.name,
					usedBy: mergeRequirementConsumers(requirementsById.get(sourceId)?.usedBy ?? []),
				},
				packageCredential,
				destination,
				ownerProjectId,
			});
		}

		// Matching needs only use access. The comparison reads the stored secret, so a match in
		// scope that the user cannot update blocks without being read.
		const updatableIds =
			inScope.length > 0
				? await this.credentialsFinder.findCredentialIdsWithScopeForUser(
						[...new Set(inScope.map(({ match }) => match.targetId))],
						user,
						['credential:update'],
					)
				: new Set<string>();
		const candidates: CredentialUpdateCandidate[] = [];
		const updates: CredentialUpdateCandidate[] = [];
		const forbidden: CredentialMatch[] = [];

		for (const { match, packageCredential, destination, ownerProjectId } of inScope) {
			const applied = this.withoutSettings(packageCredential, destination.type);
			const candidate: CredentialUpdateCandidate = {
				...match,
				targetType: destination.type,
				ownerProjectId,
				name: applied.name,
				...(applied.data !== undefined ? { data: applied.data } : {}),
				...(applied.description !== undefined ? { description: applied.description } : {}),
			};

			if (!updatableIds.has(match.targetId)) {
				// Without data the comparison reads no stored secret, so an unchanged credential
				// needs no update scope. With data it would decrypt, so it stays forbidden.
				const unchanged =
					applied.data === undefined &&
					!credentialDiffers(
						{ name: destination.name, description: destination.description, data: {} },
						applied,
					);
				if (unchanged) candidates.push(candidate);
				else forbidden.push(match);
				continue;
			}

			candidates.push(candidate);

			const differs = credentialDiffers(
				{
					name: destination.name,
					description: destination.description,
					data: await this.readStoredData(destination),
				},
				applied,
			);
			if (differs) updates.push(candidate);
		}

		return { candidates, updates, forbidden };
	}

	/**
	 * A package credential can carry settings, such as a port. An update does not apply them yet:
	 * it applies what it applied before packages carried settings, which is the expressions and the
	 * plain values that decide which expression fields show. The diff and the merge both read the
	 * result, so a changed setting is neither a difference nor a write. LIGO-1591 removes this
	 * filter and adds the choice between keeping the local value and overwriting it.
	 */
	private withoutSettings(
		packageCredential: SerializedCredential,
		destinationType: string,
	): SerializedCredential {
		if (packageCredential.data === undefined) return packageCredential;

		const { data } = keepConfirmedCredentialData(
			packageCredential.data,
			resolveCredentialProperties(this.credentialTypes, destinationType),
		);
		const { data: _all, ...rest } = packageCredential;
		return data === undefined ? rest : { ...rest, data };
	}

	/**
	 * Classifies which unresolved references block the import under the chosen
	 * missing-mode policy. Pure — the pipeline gates or reports these uniformly
	 * alongside other blocking issues.
	 */
	blockingFailures(
		request: CredentialBindingRequest,
		resolution: CredentialResolution,
	): CredentialResolutionFailure[] {
		return credentialBlockingFailures(request.missingMode, resolution);
	}

	async assertCanCreate(
		context: ImportContext,
		request: CredentialBindingRequest,
		resolution: CredentialResolution & Pick<CredentialImportPlan, 'sharedStubIds'>,
		projectPendingCreation: boolean,
	): Promise<void> {
		const toCreate = credentialsToStub(request.missingMode, resolution).filter(
			({ sourceId }) => !resolution.sharedStubIds?.has(sourceId),
		);
		if (toCreate.length === 0) return;

		// The import creates this project and makes the user its admin, so it has no scopes to look up yet.
		if (!projectPendingCreation) {
			await this.credentialsService.assertCanCreateInProject(context.user, context.projectId);
		}

		if (!credentialMissingModeUsesPackageData(request.missingMode)) return;

		const packageData = packageDataBySourceId(request.requirements);
		for (const { sourceId } of toCreate) {
			const data = packageData.get(sourceId);
			if (data !== undefined) {
				await this.credentialsService.validateStubCredentialData(
					data,
					context.user,
					context.projectId,
				);
			}
		}
	}

	/**
	 * Tells if the user can share a credential that the import creates in the owner project.
	 * The import makes the user admin of each project that it creates, so such a project needs no
	 * scope check.
	 */
	async canShareFrom(
		user: User,
		owner: { projectId: string; pendingCreation: boolean },
	): Promise<boolean> {
		if (!this.licenseState.isSharingLicensed()) return false;
		if (owner.pendingCreation) return true;
		return await userHasScopes(user, ['credential:share'], false, { projectId: owner.projectId });
	}

	/**
	 * Returns the source ids of the shared stubs that the import cannot share. A share needs the
	 * sharing licence. The user must have `credential:share` in the project that creates the stub.
	 * The user must also see the project that gets the share. The import makes the user admin of
	 * each project that it creates, so such a project needs no check.
	 */
	async unshareableStubs(
		user: User,
		receiver: { projectId: string; pendingCreation: boolean },
		stubs: Array<{ sourceId: string; ownerProjectId: string; ownerPendingCreation: boolean }>,
	): Promise<string[]> {
		if (!this.licenseState.isSharingLicensed()) return stubs.map(({ sourceId }) => sourceId);

		// `shareWithProjects` skips a project that the user cannot list, so the share would do nothing.
		const canReceive =
			receiver.pendingCreation ||
			(await userHasScopes(user, ['project:list'], false, { projectId: receiver.projectId }));
		if (!canReceive) return stubs.map(({ sourceId }) => sourceId);

		const canShareIn = new Map<string, boolean>();
		const unshareable: string[] = [];
		for (const { sourceId, ownerProjectId, ownerPendingCreation } of stubs) {
			if (ownerPendingCreation) continue;
			if (!canShareIn.has(ownerProjectId)) {
				canShareIn.set(
					ownerProjectId,
					await userHasScopes(user, ['credential:share'], false, { projectId: ownerProjectId }),
				);
			}
			if (canShareIn.get(ownerProjectId) !== true) unshareable.push(sourceId);
		}
		return unshareable;
	}

	/**
	 * Prepares each planned update without writing it, so that a validation error stops the
	 * import before its first write. Errors of `prepareUpdateData` propagate unchanged: external
	 * secrets permission and provider access, entity validation, OAuth URLs.
	 */
	async assertCanUpdate(
		context: ImportContext,
		request: CredentialBindingRequest,
		plan: CredentialImportPlan,
	): Promise<void> {
		for (const [, [update]] of plannedCredentialUpdates(request.conflictPolicy, [plan])) {
			await this.prepareUpdate(context.user, update);
		}
	}

	async apply(
		context: ImportContext,
		request: CredentialBindingRequest,
		resolution: CredentialImportPlan,
	): Promise<CredentialBindResult> {
		const bindings: ImportBindingMap = new Map(resolution.successes);
		const matched = [...resolution.successes.keys()];
		const stubbed: string[] = [];
		const seeded: string[] = [];
		const incomplete: string[] = [];

		const packageData = credentialMissingModeUsesPackageData(request.missingMode)
			? packageDataBySourceId(request.requirements)
			: new Map<string, ICredentialDataDecryptedObject>();

		const packageDescriptions = new Map(
			(request.requirements ?? [])
				.filter(({ packageDescription }) => packageDescription !== undefined)
				.map(({ id, packageDescription }) => [id, packageDescription]),
		);

		for (const credential of credentialsToStub(request.missingMode, resolution)) {
			const { sourceId, type, name } = credential;
			const targetId = resolution.stubIds.get(sourceId);
			if (type === undefined || targetId === undefined) {
				throw new UnexpectedError(
					`Cannot create stub for credential "${sourceId}": incomplete credential plan`,
				);
			}

			const data = packageData.get(sourceId);
			let boundId = targetId;
			if (resolution.sharedStubIds?.has(sourceId)) {
				// An earlier project scope of this package created it.
				const shares = await this.enterpriseCredentialsService.shareWithProjects(
					context.user,
					targetId,
					[context.projectId],
				);
				if (shares.length === 0) {
					throw new UnexpectedError(
						`Cannot share credential "${sourceId}" with project "${context.projectId}"`,
					);
				}
				this.eventService.emit('credentials-shared', {
					user: context.user,
					credentialType: type,
					credentialId: targetId,
					userIdSharer: context.user.id,
					userIdsShareesAdded: [context.projectId],
					shareesRemoved: null,
				});
			} else {
				const stubCredential = await this.credentialsService.createStubCredential(
					{
						id: targetId,
						name: name ?? sourceId,
						type,
						projectId: context.projectId,
						...(data !== undefined ? { data } : {}),
						...(packageDescriptions.has(sourceId)
							? { description: packageDescriptions.get(sourceId) }
							: {}),
					},
					context.user,
				);
				boundId = stubCredential.id;
			}

			bindings.set(sourceId, boundId);
			if (data === undefined) {
				stubbed.push(sourceId);
			} else {
				(request.requirements?.find(({ id }) => id === sourceId)?.packageDataIsComplete
					? seeded
					: incomplete
				).push(sourceId);
			}
		}

		return { bindings, matched, stubbed, seeded, incomplete };
	}

	/**
	 * Writes the planned updates under `overwrite`, one write for each destination credential.
	 * Loads, decrypts and merges again, and skips a credential that no longer differs: another
	 * scope of the import or a concurrent edit already wrote the same values. Emits
	 * `credentials-updated` for each write. Returns the source ids of the credentials it wrote.
	 */
	async applyUpdates(
		context: ImportContext,
		request: CredentialBindingRequest,
		plan: CredentialImportPlan,
	): Promise<string[]> {
		const updated: string[] = [];

		for (const [targetId, group] of plannedCredentialUpdates(request.conflictPolicy, [plan])) {
			const prepared = await this.prepareUpdate(context.user, group[0]);
			if (prepared === null) continue;

			// Like the credential UI route. `createEncryptedData` sets only the id, name, type and
			// data, and the update writes only the set columns: sharing, `isGlobal` and
			// `isResolvable` stay. The description changes only when the package decides it.
			const encrypted = await this.credentialsService.createEncryptedData({
				id: targetId,
				name: prepared.name,
				type: prepared.type,
				data: prepared.data,
			});
			if (prepared.description !== undefined) encrypted.description = prepared.description;
			const saved = await this.credentialsService.update(
				targetId,
				encrypted,
				{ kind: 'user', user: context.user },
				prepared.data,
				{ user: context.user },
			);
			if (saved === null) throw credentialNotFound(group[0]);

			await this.emitCredentialUpdated(context.user, saved, prepared.data, context.ctx);
			updated.push(...group.map(({ sourceId }) => sourceId));
		}

		return updated;
	}

	/**
	 * The same event as a credential save in the UI or the public API, so that its listeners
	 * (agent runtime cache, activity, log streaming, telemetry) see an import update too.
	 */
	private async emitCredentialUpdated(
		user: User,
		saved: CredentialsEntity,
		data: ICredentialDataDecryptedObject,
		ctx: OperationContext = {},
	): Promise<void> {
		this.eventService.emit('credentials-updated', {
			user,
			credentialType: saved.type,
			credentialId: saved.id,
			credentialName: saved.name,
			credentialDescriptionLength: saved.description?.length ?? 0,
			isDynamic: saved.isResolvable ?? false,
			usesExternalSecrets: getExternalSecretExpressionPaths(data).length > 0,
			jweEnabled: data.jweEnabled === true,
			supportsManagedAuth: this.credentialsOverwrites.supportsManagedAuth(saved.type),
			usesManagedAuth: this.credentialsOverwrites.usesManagedAuth(saved.type, data),
			managedAppVersion: this.credentialsOverwrites.getManagedAppVersion(saved.type, data),
			loginId: loginIdOf(ctx),
		});
	}

	/**
	 * The data that one update writes, prepared like the credential UI prepares a save. `null`
	 * when the stored credential already holds what the package writes. The decrypted data
	 * stays with the caller and is never logged.
	 */
	private async prepareUpdate(
		user: User,
		update: CredentialUpdateCandidate,
	): Promise<{
		name: string;
		type: string;
		data: ICredentialDataDecryptedObject;
		description?: string | null;
	} | null> {
		// `prepareUpdateData` reads the owner project from the `shared` relation.
		const credential = await this.credentialsFinder.findById(update.targetId, {
			includeSharedProject: true,
		});
		if (!credential) throw credentialNotFound(update);

		const stored = await this.readStoredData(credential);
		if (
			!credentialDiffers(
				{ name: credential.name, description: credential.description, data: stored },
				update,
			)
		) {
			return null;
		}

		const merged = mergeIntoStored(stored, update.data ?? {});
		delete merged.oauthTokenData;

		// The default merge, not `partial`: `partial` adds all stored values back, which also
		// keeps the token that the client-credentials decision drops. `merged` already holds
		// the stored values.
		const prepared = await this.credentialsService.prepareUpdateData(
			user,
			{
				name: update.name,
				type: credential.type,
				data: merged,
				...(update.description !== undefined ? { description: update.description } : {}),
			},
			credential,
		);
		if (!isCredentialData(prepared.data)) {
			throw new UnexpectedError(`Prepared data of credential "${credential.id}" is not an object`);
		}

		return {
			name: prepared.name,
			type: credential.type,
			data: prepared.data,
			// Undefined when the package does not decide it or the instance has descriptions off.
			...(prepared.description !== undefined ? { description: prepared.description } : {}),
		};
	}

	/**
	 * The stored data, decrypted. Unreadable data blocks the import: read as empty, it would
	 * compare as different, and the merge would replace the stored values.
	 */
	private async readStoredData(
		credential: CredentialsEntity,
	): Promise<ICredentialDataDecryptedObject> {
		try {
			return await this.credentialsService.decryptOrFail(credential);
		} catch (error) {
			if (!(error instanceof CredentialDataError)) throw error;
			throw new UnprocessableRequestError(
				`n8n cannot read the stored data of credential "${credential.name}" (${credential.id}). The import cannot compare or update it.`,
				'Fix or recreate the credential in this instance, or import with the "keep-existing" conflict policy.',
			);
		}
	}
}

function credentialNotFound(update: CredentialUpdateCandidate): NotFoundError {
	return new NotFoundError(
		`Credential "${update.targetName}" (${update.targetId}) does not exist. The import cannot update it.`,
	);
}

/** `prepareUpdateData` returns the decrypted data in `data`, which the entity types as a string. */
function isCredentialData(data: unknown): data is ICredentialDataDecryptedObject {
	return isRecord(data);
}

/** Non-empty bundled expression data per source id; empty data means an empty stub. */
function packageDataBySourceId(
	requirements: PlacedCredentialRequirement[] | undefined,
): Map<string, ICredentialDataDecryptedObject> {
	const data = new Map<string, ICredentialDataDecryptedObject>();
	for (const requirement of requirements ?? []) {
		if (requirement.packageData !== undefined && Object.keys(requirement.packageData).length > 0) {
			// Zod-validated plain JSON is what Cipher encrypts at rest, but CredentialInformation
			// cannot type a mixed-element array, so the compatibility is asserted, not inferred.
			data.set(requirement.id, requirement.packageData as ICredentialDataDecryptedObject);
		}
	}
	return data;
}
