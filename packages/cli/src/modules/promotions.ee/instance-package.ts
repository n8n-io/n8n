import type { User } from '@n8n/db';

import { HashingPackageWriter } from '@/modules/n8n-packages/io/hashing-package-writer';
import type { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import {
	CredentialExportPolicy,
	ExportDependencyPolicy,
	ExportVersionPolicy,
	type ExportPackageRequest,
} from '@/modules/n8n-packages/n8n-packages.types';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import { parsePackageFiles, type PackageFile } from './base-branch-files';
import { PACKAGE_SUBFOLDER } from './constants';
import {
	blobShaWithoutCredentialNames,
	isWorkflowFile,
} from './workflow-blob-without-credential-names';

/** The projects as this instance would export them, without writing any file. */
export type InstancePackage = {
	files: readonly PackageFile[];
	manifest: PackageManifest;
	/** File content by package path, for the files that the caller asked to keep. */
	contents: ReadonlyMap<string, string>;
	/** By package path, the SHA of each workflow file without credential names. */
	workflowShasWithoutCredentialNames: ReadonlyMap<string, string>;
};

/**
 * What every Promote exports, whatever its scope. Promote, its preview and Apply compare the files
 * that this request writes, so one scope that differs shows every credential as modified.
 */
export const PROMOTION_EXPORT_DEFAULTS = {
	includeAgents: false,
	includeVariableValues: true,
	includeTags: true,
	// Archived workflows travel too, so the target archives them instead of removing them.
	includeArchived: true,
	// One workflow with a deleted data table must not stop the promotion of all the others.
	keepMissingDataTableReferences: true,
	versionPolicy: ExportVersionPolicy.Latest,
	credentialExportPolicy: CredentialExportPolicy.ExpressionsAndSettings,
	allowCredentialValueTransfer: true,
} as const satisfies Partial<ExportPackageRequest>;

/** What an instance Promote exports to the branch. */
export function instancePromotionExportRequest({
	user,
	projectIds,
	credentialIds,
}: {
	user: User;
	projectIds: string[];
	/**
	 * Credentials of the projects to write although no workflow uses them. A project Promote writes
	 * them too. Without them, this Promote removes them from the branch and the project Promote
	 * preview lists them again.
	 */
	credentialIds: string[];
}): ExportPackageRequest {
	return {
		user,
		projectIds,
		projectCredentialIds: credentialIds,
		...PROMOTION_EXPORT_DEFAULTS,
		// Personal projects stay out, so a sub-workflow of a personal project stays a reference.
		// Promote lists it as a missing dependency, and the caller confirms it.
		dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
		omitCredentialsOutsideExportedProjects: true,
	};
}

export async function exportInstancePackage(
	packagesService: N8nPackagesService,
	user: User,
	projectIds: string[],
	{
		keepContent,
		credentialIds,
	}: {
		keepContent?: (path: string) => boolean;
		/** Credentials of the exported projects to write although no workflow uses them. */
		credentialIds?: string[];
	} = {},
): Promise<InstancePackage> {
	const writer = new HashingPackageWriter();
	const contents = new Map<string, string>();
	const workflowShasWithoutCredentialNames = new Map<string, string>();
	const { manifest } = await packagesService.exportPackageToWriter(
		{
			user,
			projectIds,
			projectCredentialIds: credentialIds,
			...PROMOTION_EXPORT_DEFAULTS,
			dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
			// As a Promote writes it, so a preview does not list a credential of another project.
			omitCredentialsOutsideExportedProjects: true,
		},
		{
			writeDirectory: (path) => writer.writeDirectory(path),
			writeFile(path, content) {
				writer.writeFile(path, content);
				const packagePath = `${PACKAGE_SUBFOLDER}/${path}`;
				if (keepContent?.(packagePath)) contents.set(packagePath, String(content));
				if (isWorkflowFile(packagePath)) {
					workflowShasWithoutCredentialNames.set(
						packagePath,
						blobShaWithoutCredentialNames(content),
					);
				}
			},
		},
	);
	const files = parsePackageFiles(
		writer.finalize().map((file) => ({
			...file,
			path: `${PACKAGE_SUBFOLDER}/${file.path}`,
		})),
		{ exportRoot: PACKAGE_SUBFOLDER, projectIds },
	);
	return { files, manifest, contents, workflowShasWithoutCredentialNames };
}

/** By package path, the SHA that the Apply preview and its details compare for each file. */
export function applyComparisonShas(instance: InstancePackage): Map<string, string> {
	return new Map(
		instance.files.map(({ path, blobSha }) => [
			path,
			instance.workflowShasWithoutCredentialNames.get(path) ?? blobSha,
		]),
	);
}
