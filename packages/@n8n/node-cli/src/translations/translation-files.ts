import { isRecord } from '@n8n/utils/is-record';
import fs from 'node:fs/promises';
import path from 'node:path';

export const TRANSLATIONS_DIR = 'translations';

/** n8n takes the English text from the node, so the build does not copy this folder. */
export const ENGLISH = 'en';

export const KINDS = ['nodes', 'credentials'] as const;
export type Kind = (typeof KINDS)[number];

const FILE_EXTENSION = '.json';

/** The same rule as the n8n loader, so that a name cannot point to a different folder. */
export const isFileName = (name: string) =>
	name !== '' && !name.startsWith('.') && !name.includes('/') && !name.includes('\\');

export const toFileName = (name: string) => name + FILE_EXTENSION;

export const toDisplayPath = (...segments: string[]) => segments.join('/');

/** Some editors start a file with a byte order mark, which `JSON.parse` does not accept. */
export function parseTranslationFile(text: string): unknown {
	return JSON.parse(text.startsWith('﻿') ? text.slice(1) : text);
}

export async function listFolders(dir: string): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

export async function listTranslationFiles(dir: string): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(FILE_EXTENSION))
		.map((entry) => path.basename(entry.name, FILE_EXTENSION))
		.sort();
}

export class TranslationFileError extends Error {}

/** The same rule as `toLocaleCode` in `packages/cli/src/services/locales/locale-folder-name.ts`. */
function toLocaleCode(tag: string): string | undefined {
	let code: string;
	try {
		[code] = Intl.getCanonicalLocales(tag);
	} catch {
		return undefined;
	}

	// `Intl` accepts a language subtag of 5 to 8 letters, for example `german`. A real language
	// code has 2 or 3 letters.
	const [language] = code.split('-');
	if (language.length < 2 || language.length > 3) return undefined;

	return code;
}

function checkLanguageFolderName(name: string) {
	const folder = toDisplayPath(TRANSLATIONS_DIR, name);
	const code = toLocaleCode(name);
	if (code === undefined) {
		const suggestion = toLocaleCode(name.replaceAll('_', '-'));
		throw new TranslationFileError(
			`The folder "${folder}" is not a language tag. ${
				suggestion ? `Rename it to "${suggestion}".` : 'Use a tag such as "es" or "pt-BR".'
			}`,
		);
	}
	if (code !== name) {
		throw new TranslationFileError(
			`Rename the folder "${folder}" to "${toDisplayPath(TRANSLATIONS_DIR, code)}". n8n reads only the canonical name of a language.`,
		);
	}
}

type LanguageFile = { relativePath: string; displayPath: string };

async function listLanguageFiles(translationsDir: string) {
	const languages = (await listFolders(translationsDir)).filter((name) => name !== ENGLISH);

	const files: LanguageFile[] = [];
	for (const language of languages) {
		for (const kind of KINDS) {
			for (const name of await listTranslationFiles(path.join(translationsDir, language, kind))) {
				files.push({
					relativePath: path.join(language, kind, toFileName(name)),
					displayPath: toDisplayPath(TRANSLATIONS_DIR, language, kind, toFileName(name)),
				});
			}
		}
	}

	return { languages, files };
}

/** n8n skips a language folder or a file that it cannot use, so the build stops for it. */
export async function checkTranslationFiles(packageDir: string): Promise<void> {
	const translationsDir = path.join(packageDir, TRANSLATIONS_DIR);
	const { languages, files } = await listLanguageFiles(translationsDir);

	for (const language of languages) checkLanguageFolderName(language);

	for (const { relativePath, displayPath } of files) {
		let content: unknown;
		try {
			content = parseTranslationFile(
				await fs.readFile(path.join(translationsDir, relativePath), 'utf-8'),
			);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new TranslationFileError(`${displayPath} is not valid JSON: ${reason}`);
		}
		if (!isRecord(content)) {
			throw new TranslationFileError(`${displayPath} is not a JSON object.`);
		}
	}
}

export async function copyTranslationFiles(packageDir: string): Promise<void> {
	const translationsDir = path.join(packageDir, TRANSLATIONS_DIR);
	const distDir = path.join(packageDir, 'dist', TRANSLATIONS_DIR);
	await fs.rm(distDir, { recursive: true, force: true });

	const { files } = await listLanguageFiles(translationsDir);
	for (const { relativePath } of files) {
		const destination = path.join(distDir, relativePath);
		await fs.mkdir(path.dirname(destination), { recursive: true });
		await fs.cp(path.join(translationsDir, relativePath), destination);
	}
}
