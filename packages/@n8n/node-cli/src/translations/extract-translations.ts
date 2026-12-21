import { isRecord } from '@n8n/utils/is-record';
import fs from 'node:fs/promises';
import path from 'node:path';

import { loadPackageTypes } from './load-package-types';
import type { TranslationConflict } from './translation-keys.mjs';
import {
	ENGLISH,
	isFileName,
	KINDS,
	type Kind,
	listFolders,
	listTranslationFiles,
	parseTranslationFile,
	toDisplayPath,
	toFileName,
	TRANSLATIONS_DIR,
} from './translation-files';

export type ExtractResult = {
	nodeFileCount: number;
	credentialFileCount: number;
	keyCount: number;
	conflicts: Array<TranslationConflict & { file: string }>;
	/** The keys of an English file that the file of another language does not have. */
	missingKeys: Array<{ file: string; keys: string[] }>;
	/** The files of an English file that another language does not have. */
	missingFiles: string[];
	/** The files of other languages that match no node and no credential type. */
	unmatchedFiles: string[];
	/** The files of other languages that the command cannot read. */
	unreadableFiles: Array<{ file: string; reason: string }>;
	/** The credential types that the nodes use and that the package does not declare. */
	externalCredentials: Array<{ node: string; credential: string }>;
};

type EnglishFile = { kind: Kind; name: string; content: Record<string, unknown> };

/**
 * Writes the English translation file of each node and credential type of the package to
 * `translations/en`, and compares the files of the other languages with them. The command owns
 * the English folder: it deletes each English file that matches no type. It never changes the
 * files of the other languages.
 */
export async function extractTranslations(packageDir: string): Promise<ExtractResult> {
	const { nodes, credentials, externalCredentials } = await loadPackageTypes(packageDir);

	for (const name of [...nodes.keys(), ...credentials.keys()]) {
		if (!isFileName(name)) {
			throw new Error(`The type name "${name}" cannot be a file name.`);
		}
	}

	// The key rules are in a plain JavaScript file, which the script in scripts/i18n also uses.
	const { buildNodeTranslationFile, buildCredentialTranslationFile } = await import(
		'./translation-keys.mjs'
	);

	const englishFiles: EnglishFile[] = [];
	const conflicts: ExtractResult['conflicts'] = [];

	for (const [name, versions] of [...nodes].sort(byName)) {
		const file = buildNodeTranslationFile(versions);
		englishFiles.push({ kind: 'nodes', name, content: file.content });
		conflicts.push(...withFile(file.conflicts, 'nodes', name));
	}
	for (const [name, credential] of [...credentials].sort(byName)) {
		const file = buildCredentialTranslationFile(credential);
		if (Object.keys(file.content).length === 0) continue;
		englishFiles.push({ kind: 'credentials', name, content: file.content });
		conflicts.push(...withFile(file.conflicts, 'credentials', name));
	}

	const translationsDir = path.join(packageDir, TRANSLATIONS_DIR);
	await writeEnglishFiles(path.join(translationsDir, ENGLISH), englishFiles);

	const comparison = await compareLanguages(translationsDir, englishFiles);

	return {
		nodeFileCount: englishFiles.filter(({ kind }) => kind === 'nodes').length,
		credentialFileCount: englishFiles.filter(({ kind }) => kind === 'credentials').length,
		keyCount: englishFiles.reduce((count, file) => count + toKeys(file).length, 0),
		conflicts,
		...comparison,
		externalCredentials: uniqueBy(
			externalCredentials,
			({ node, credential }) => `${node}/${credential}`,
		),
	};
}

const uniqueBy = <T>(items: T[], toKey: (item: T) => string) => [
	...new Map(items.map((item) => [toKey(item), item])).values(),
];

const byName = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : Number(a > b));

function withFile(conflicts: TranslationConflict[], kind: Kind, name: string) {
	const file = toDisplayPath(TRANSLATIONS_DIR, ENGLISH, kind, toFileName(name));
	return conflicts.map((conflict) => ({ file, ...conflict }));
}

async function writeEnglishFiles(englishDir: string, files: EnglishFile[]) {
	for (const kind of KINDS) {
		const kindDir = path.join(englishDir, kind);
		const names = new Set(files.filter((file) => file.kind === kind).map(({ name }) => name));
		for (const name of await listTranslationFiles(kindDir)) {
			if (!names.has(name)) await fs.rm(path.join(kindDir, toFileName(name)));
		}
	}

	for (const { kind, name, content } of files) {
		const filePath = path.join(englishDir, kind, toFileName(name));
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, `${JSON.stringify(content, null, '\t')}\n`);
	}
}

/** The keys of a file. A key of a node file starts with its section, for example `nodeView.`. */
function toKeys({ kind, content }: Pick<EnglishFile, 'kind' | 'content'>): string[] {
	if (kind === 'credentials') return Object.keys(content);

	return ['header', 'nodeView'].flatMap((section) => {
		const entries = content[section];
		return isRecord(entries) ? Object.keys(entries).map((key) => `${section}.${key}`) : [];
	});
}

async function compareLanguages(translationsDir: string, englishFiles: EnglishFile[]) {
	const missingKeys: ExtractResult['missingKeys'] = [];
	const missingFiles: string[] = [];
	const unmatchedFiles: string[] = [];
	const unreadableFiles: ExtractResult['unreadableFiles'] = [];

	const languages = (await listFolders(translationsDir)).filter((name) => name !== ENGLISH);
	for (const language of languages) {
		for (const kind of KINDS) {
			const kindDir = path.join(translationsDir, language, kind);
			const names = await listTranslationFiles(kindDir);
			const englishOfKind = englishFiles.filter((file) => file.kind === kind);
			const displayPath = (name: string) =>
				toDisplayPath(TRANSLATIONS_DIR, language, kind, toFileName(name));

			for (const name of names) {
				if (!englishOfKind.some((file) => file.name === name))
					unmatchedFiles.push(displayPath(name));
			}

			for (const englishFile of englishOfKind) {
				if (!names.includes(englishFile.name)) {
					missingFiles.push(displayPath(englishFile.name));
					continue;
				}

				let content: unknown;
				try {
					const text = await fs.readFile(path.join(kindDir, toFileName(englishFile.name)), 'utf-8');
					content = parseTranslationFile(text);
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					unreadableFiles.push({ file: displayPath(englishFile.name), reason });
					continue;
				}
				if (!isRecord(content)) {
					unreadableFiles.push({
						file: displayPath(englishFile.name),
						reason: 'not a JSON object',
					});
					continue;
				}

				const keys = new Set(toKeys({ kind, content }));
				const missing = toKeys(englishFile).filter((key) => !keys.has(key));
				if (missing.length > 0)
					missingKeys.push({ file: displayPath(englishFile.name), keys: missing });
			}
		}
	}

	return { missingKeys, missingFiles, unmatchedFiles, unreadableFiles };
}
