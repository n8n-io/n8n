import type { INodeProperties } from 'n8n-workflow';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { compareOperations, loadProperties } from './contract';

export const listOf = (title: string, items: string[]) =>
	items.length > 0 ? [title, ...items.map((item) => `- ${item}`)] : [];

export async function findOutOfDate(
	file: string,
	content: string,
	properties: INodeProperties[],
): Promise<string[]> {
	const committed = await readFile(file, 'utf8').catch(() => undefined);
	if (committed === content) return [];

	const { added, removed } = compareOperations(
		committed === undefined ? [] : await loadProperties(file),
		properties,
	);
	return [
		`${path.relative(process.cwd(), file)} is out of date. Run: pnpm --filter @n8n/n8n-node-codegen generate`,
		...listOf(
			'These operations are not in the file yet. Test them, or add them to exclude in overrides.ts with a reason:',
			added,
		),
		...listOf('These operations are still in the file, but not in the node:', removed),
		'See "Add an operation to the node" in packages/@n8n/n8n-node-codegen/README.md.',
	];
}
