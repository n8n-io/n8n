import { BadRequestError } from '@n8n/errors';
import { jsonParse } from 'n8n-workflow';
import type { z } from 'zod';

import { entityFilePath, skillMetadataFilePath } from './manifest-entry';
import type { PackageReader } from './package-reader';
import {
	skillContentSchema,
	skillMetadataSchema,
	serializedVersionedSkillSchema,
	type SerializedSkillFiles,
} from '../spec/serialized/skill-snapshot.schema';

export async function readSnapshotFile<T>(
	source: Pick<PackageReader, 'readFile'>,
	path: string,
	schema: z.ZodType<T>,
): Promise<T> {
	let file: Buffer;
	try {
		file = await source.readFile(path);
	} catch (cause) {
		throw BadRequestError.wrap(`Missing file at ${path}. Export the package again.`, cause);
	}
	let raw: unknown;
	try {
		raw = jsonParse<unknown>(file.toString('utf-8'));
	} catch (cause) {
		throw BadRequestError.wrap(`Package file at ${path} is not valid JSON.`, cause);
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		throw BadRequestError.wrap(`Package file at ${path} failed schema validation.`, result.error);
	}
	return result.data;
}

/** The same pair of files describes a Skill in a Git checkout and in an archive. */
export async function readSkillFiles(
	source: Pick<PackageReader, 'readFile'>,
	target: string,
): Promise<SerializedSkillFiles> {
	const metadata = await readSnapshotFile(
		source,
		skillMetadataFilePath(target),
		skillMetadataSchema,
	);
	const content = await readSnapshotFile(
		source,
		entityFilePath('skills', target),
		skillContentSchema,
	);
	const result = serializedVersionedSkillSchema.safeParse({ ...metadata, ...content });
	if (!result.success)
		throw BadRequestError.wrap(
			`Inconsistent Skill snapshots or metadata at ${target}.`,
			result.error,
		);
	return result.data;
}
