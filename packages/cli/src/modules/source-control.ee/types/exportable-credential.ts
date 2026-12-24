import type { CredentialUsageScope } from '@n8n/db';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import type { RemoteResourceOwner, StatusResourceOwner } from './resource-owner';

export interface ExportableCredential {
	id: string;
	name: string;
	type: string;
	data: ICredentialDataDecryptedObject;

	/**
	 * Pull uses the source owner for new credentials and transfers to team projects.
	 */
	ownedBy: RemoteResourceOwner | null;

	/**
	 * Whether this credential is globally accessible across all projects.
	 */
	isGlobal?: boolean;

	/**
	 * Whether this credential is resolved per-user at runtime by a credential
	 * resolver ("private"/dynamic credential). Carried across environments so the
	 * resolvable nature survives promotion. The resolver binding itself
	 * (resolverId) is instance-local and handled separately (see IAM-906).
	 */
	isResolvable?: boolean;

	/**
	 * Whether dynamic resolution may fall back to the static credential data when
	 * resolution fails. Travels with `isResolvable`.
	 */
	resolvableAllowFallback?: boolean;
	usageScope?: CredentialUsageScope;
}

export type StatusExportableCredential = Omit<ExportableCredential, 'ownedBy'> & {
	filename: string;
	ownedBy?: StatusResourceOwner;
};
