import type { INodeProperties } from 'n8n-workflow';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { compareOperations, loadProperties } from './contract';

const GENERATED_FILE = /\.generated\.ts$/;

export const listOf = (title: string, items: string[]) =>
	items.length > 0 ? [title, ...items.map((item) => `- ${item}`)] : [];

export async function listGeneratedFiles(dir: string): Promise<string[]> {
	const names = await readdir(dir).catch(() => []);
	return names.filter((name) => GENERATED_FILE.test(name)).sort();
}

async function readGeneratedFiles(dir: string): Promise<Map<string, string>> {
	const names = await listGeneratedFiles(dir);
	const contents = await Promise.all(
		names.map(async (name) => await readFile(path.join(dir, name), 'utf8')),
	);
	return new Map(names.map((name, index) => [name, contents[index]]));
}

export function compareFiles(committed: Map<string, string>, generated: Map<string, string>) {
	const names = [...generated.keys()];
	return {
		outOfDate: names.filter(
			(name) => committed.has(name) && committed.get(name) !== generated.get(name),
		),
		missing: names.filter((name) => !committed.has(name)),
		extra: [...committed.keys()].filter((name) => !generated.has(name)),
	};
}

export async function findOutOfDate(
	file: string,
	files: Map<string, string>,
	properties: INodeProperties[],
): Promise<string[]> {
	const dir = path.dirname(file);
	const committed = await readGeneratedFiles(dir);
	const { outOfDate, missing, extra } = compareFiles(committed, files);
	if (outOfDate.length + missing.length + extra.length === 0) return [];

	const loaded = committed.has(path.basename(file))
		? await loadProperties(file).catch(() => undefined)
		: [];
	const { added, removed } =
		loaded === undefined ? { added: [], removed: [] } : compareOperations(loaded, properties);
	return [
		`${path.relative(process.cwd(), dir)} is out of date. Run: pnpm --filter @n8n/n8n-node-codegen generate`,
		...listOf('These files are out of date:', outOfDate),
		...listOf('These files are missing:', missing),
		...listOf('These files are extra:', extra),
		...listOf(
			'These operations are not in the files yet. Test them, or add them to exclude in overrides.ts with a reason:',
			added,
		),
		...listOf('These operations are still in the files, but not in the node:', removed),
		'See "Add an operation to the node" in packages/@n8n/n8n-node-codegen/README.md.',
	];
}
