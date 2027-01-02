import type { CredentialsEntity, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import { Credentials } from 'n8n-core';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { CredentialsFinderService } from '@n8n/backend-services';

import { CredentialTypes } from '@/credential-types';

import { shapeCredentialFile } from './credential-file-shape';
import { selectCredentialDataForExport } from './credential-export-policy';
import { resolveCredentialProperties } from './credential-shareable-values';
import { CredentialSerializer } from './credential.serializer';
import type { CredentialRequirement } from './credential.types';
import { projectScopedDirectory, writeManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { CredentialExportPolicy } from '../../n8n-packages.types';
import type { ManifestEntry } from '../../spec/manifest.schema';
import type { PackageCredentialRequirement } from '../../spec/requirements.schema';
import { addRequirementUsage, type RequirementUsage } from '../requirement-source';

interface CredentialGroup extends RequirementUsage {
	// Keep authored metadata when the credential is not accessible.
	fallback: CredentialRequirement;
}

export interface CredentialExportRequest {
	user: User;
	requirements: CredentialRequirement[];
	writer: PackageWriter;
	credentialExportPolicy: CredentialExportPolicy;
	/** An internal promotion transfers data without returning it to the caller. */
	allowCredentialValueTransfer?: boolean;
	/** Target directory of each exported project (`projects/<slug>-<id>`), keyed by project id. */
	projectTargetsById?: Map<string, string>;
	/**
	 * Credentials to write although no workflow of the package requires them. They get a file and a
	 * manifest entry but no requirement row. An id that a requirement already covers is skipped.
	 */
	additionalCredentialIds?: string[];
	/**
	 * Writes a required credential only when a project of `projectTargetsById` owns it. Another
	 * required credential keeps its requirement row and gets no file.
	 */
	omitCredentialsOutsideExportedProjects?: boolean;
}

export interface CredentialExportResult {
	entries: ManifestEntry[];
	requirements: PackageCredentialRequirement[];
}

@Service()
export class CredentialExporter {
	constructor(
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly credentialSerializer: CredentialSerializer,
		private readonly credentialTypes: CredentialTypes,
	) {}

	async export(request: CredentialExportRequest): Promise<CredentialExportResult> {
		const entries: ManifestEntry[] = [];
		const requirements: PackageCredentialRequirement[] = [];
		const grouped = this.groupByCredentialId(request.requirements);
		const idsWithValues = await this.findIdsWithValues(request, [
			...grouped.keys(),
			...(request.additionalCredentialIds ?? []),
		]);

		for (const [credentialId, { fallback, usedBy }] of grouped) {
			const credential = await this.credentialsFinder.findCredentialForUser(
				credentialId,
				request.user,
				['credential:read'],
			);

			// Use authored metadata if the credential is not accessible.
			const { id, name, type } = credential ?? {
				id: credentialId,
				name: fallback.credentialName,
				type: fallback.credentialType,
			};

			if (credential && this.isWritten(credential, request)) {
				entries.push(await this.writeCredential(credential, request, idsWithValues));
			}

			requirements.push({
				id,
				name,
				type,
				usedBy,
			});
		}

		const required = new Set(requirements.map(({ id }) => id));
		for (const credentialId of new Set(request.additionalCredentialIds)) {
			if (required.has(credentialId)) continue;
			const credential = await this.credentialsFinder.findCredentialForUser(
				credentialId,
				request.user,
				['credential:read'],
			);
			// A selected credential must not drop out of the package without a trace. A missing credential
			// looks the same as an unreadable one, so the response does not reveal that it exists.
			if (!credential) {
				throw new ForbiddenError(`You cannot read the credential "${credentialId}"`);
			}
			entries.push(await this.writeCredential(credential, request, idsWithValues));
		}

		return { entries, requirements };
	}

	/** Promote can transfer values for each credential that passes the read and ownership checks. */
	private async findIdsWithValues(
		request: CredentialExportRequest,
		credentialIds: string[],
	): Promise<Set<string>> {
		if (request.credentialExportPolicy === 'no-values' || credentialIds.length === 0) {
			return new Set();
		}
		if (request.allowCredentialValueTransfer) return new Set(credentialIds);

		return await this.credentialsFinder.findCredentialIdsWithScopeForUser(
			[...new Set(credentialIds)],
			request.user,
			['credential:read', 'credential:update'],
		);
	}

	private async writeCredential(
		credential: CredentialsEntity,
		request: CredentialExportRequest,
		idsWithValues: Set<string>,
	): Promise<ManifestEntry> {
		const policy = idsWithValues.has(credential.id) ? request.credentialExportPolicy : 'no-values';
		let decryptedData: ICredentialDataDecryptedObject | undefined;
		const expressionData = await selectCredentialDataForExport(policy, async () => {
			decryptedData = await new Credentials(
				{ id: credential.id, name: credential.name },
				credential.type,
				credential.data,
			).getData();
			return decryptedData;
		});
		const shape = shapeCredentialFile(policy, {
			credentialId: credential.id,
			expressionData,
			decryptedData,
			properties: resolveCredentialProperties(this.credentialTypes, credential.type),
		});
		return await writeManifestEntry(
			request.writer,
			'credentials',
			projectScopedDirectory(
				'credentials',
				this.ownerProjectId(credential),
				request.projectTargetsById,
			),
			{ id: credential.id, name: credential.name },
			this.credentialSerializer.serialize(credential, shape),
		);
	}

	/** A promotion carries a credential only inside the project that owns it. */
	private isWritten(credential: CredentialsEntity, request: CredentialExportRequest): boolean {
		if (!request.omitCredentialsOutsideExportedProjects) return true;
		const ownerProjectId = this.ownerProjectId(credential);
		return ownerProjectId !== undefined && !!request.projectTargetsById?.has(ownerProjectId);
	}

	/** A credential has no owner column: its owner is the project on the `credential:owner` sharing. */
	private ownerProjectId(credential: CredentialsEntity): string | undefined {
		return credential.shared?.find((sharing) => sharing.role === 'credential:owner')?.projectId;
	}

	private groupByCredentialId(requirements: CredentialRequirement[]): Map<string, CredentialGroup> {
		const grouped = new Map<string, CredentialGroup>();
		for (const requirement of requirements) {
			const group = grouped.get(requirement.credentialId) ?? {
				fallback: { ...requirement },
				usedBy: [],
			};
			// Workflow consumers require both fields, even when an Agent was seen first.
			if ('workflowId' in requirement && !('workflowId' in group.fallback)) {
				group.fallback = { ...requirement };
			}
			group.fallback.credentialName ??= requirement.credentialName;
			group.fallback.credentialType ??= requirement.credentialType;
			addRequirementUsage(group, requirement);
			grouped.set(requirement.credentialId, group);
		}
		return grouped;
	}
}
