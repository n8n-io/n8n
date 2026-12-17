import { type SerializedWorkflowMetadata, serializedWorkflowMetadataSchema } from '@n8n/api-types';
import { UserError } from '@n8n/errors';
import { jsonParse } from 'n8n-workflow';
import { ZodError } from 'zod';

import { workflowMetadataFilePath } from './manifest-entry';
import type { PackageReader } from './package-reader';

/**
 * Reads and validates the metadata file of a workflow. The importer and the promotion derive
 * both use it, so a workflow that passes Promote cannot fail this check during Apply.
 */
export async function readWorkflowMetadataFile(
	source: Pick<PackageReader, 'readFile'>,
	workflowTarget: string,
): Promise<SerializedWorkflowMetadata> {
	const path = workflowMetadataFilePath(workflowTarget);

	let content: Buffer;
	try {
		content = await source.readFile(path);
	} catch (cause) {
		throw new UserError(
			`Package workflow metadata file is missing at ${path}. Export the package again from an instance that runs this version.`,
			{ cause },
		);
	}

	const wire = jsonParse<unknown>(content.toString('utf-8'), {
		errorMessage: `Package workflow metadata file at ${path} is not valid JSON.`,
	});

	try {
		return serializedWorkflowMetadataSchema.parse(wire);
	} catch (cause) {
		if (cause instanceof ZodError) {
			throw new UserError(`Package workflow metadata file at ${path} failed schema validation.`, {
				cause,
			});
		}
		throw cause;
	}
}
