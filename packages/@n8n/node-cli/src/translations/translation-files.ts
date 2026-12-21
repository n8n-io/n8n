import { isRecord } from '@n8n/utils/is-record';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The folder of the translation files in a node package:
 *
 *   translations/<locale>/nodes/<node name>.json
 *   translations/<locale>/credentials/<credential type>.json
 *
 * `n8n-node build` copies it to `dist/translations`, where n8n reads it. The layout and the file
 * format are the same as the layout and the format of a language folder in `N8N_LOCALES_DIR`.
 */
export const TRANSLATIONS_DIR = 'translations';

/** The folder of the English files. n8n takes the English text from the node, so the build does not copy it. */
export const ENGLISH = 'en';

export const KINDS = ['nodes', 'credentials'] as const;
export type Kind = (typeof KINDS)[number];

const FILE_EXTENSION = '.json';

/** The same rule as the n8n loader: a name that cannot point to a different folder. */
export const isFileName = (name: string) =>
	name !== '' && !name.startsWith('.') && !name.includes('/') && !name.includes('\\');

export const toFileName = (name: string) => name + FILE_EXTENSION;

/** A path for messages, with forward slashes on each platform. */
export const toDisplayPath = (...segments: string[]) => segments.join('/');

/** Parses a translation file. Some editors start a file with a byte order mark, which is not valid JSON. */
export function parseTranslationFile(text: string): unknown {
	return JSON.parse(text.startsWith('﻿') ? text.slice(1) : text);
}

/** The names of the subfolders of a folder, or nothing if the folder does not exist. */
export async function listFolders(dir: string): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

/** The names of the translation files in a folder, without the extension. */
export async function listTranslationFiles(dir: string): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(FILE_EXTENSION))
		.map((entry) => path.basename(entry.name, FILE_EXTENSION))
		.sort();
}

/** A translation folder or file that n8n cannot use. The build stops for it. */
export class TranslationFileError extends Error {}

/**
 * Returns the canonical form of a language tag, or `undefined` if the tag is not usable as a
 * locale code. The same rule as `toLocaleCode` in `packages/cli/src/services/locales/locale-folder-name.ts`.
 */
function toLocaleCode(tag: string): string | undefined {
	let code: string;
	try {
		[code] = Intl.getCanonicalLocales(tag);
	} catch {
		return undefined;
	}

	// BCP 47 permits a language subtag of 5 to 8 letters, so `Intl` accepts a word such as
	// `german`. No such subtag is registered. A language code has two or three letters.
	const [language] = code.split('-');
	if (language.length < 2 || language.length > 3) return undefined;

	return code;
}

/**
 * n8n reads the folder of a language with the code of the language of the instance, so the name
 * must be the canonical code: a package folder `es-mx` never loads for the language `es-MX`.
 */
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

/** The language folders apart from English, and their translation files. */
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

/**
 * Checks each language folder apart from English: the folder name must be a canonical language
 * tag, and each file must be a JSON object. n8n skips a folder or a file that breaks these rules,
 * so the build stops for it and the author does not find the problem only in n8n.
 *
 * @throws {TranslationFileError} For the first folder or file that breaks a rule.
 */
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

/** Copies each language folder apart from English to `dist/translations`, with no change to the files. */
export async function copyTranslationFiles(packageDir: string): Promise<void> {
	const translationsDir = path.join(packageDir, TRANSLATIONS_DIR);
	const { files } = await listLanguageFiles(translationsDir);

	for (const { relativePath } of files) {
		const destination = path.join(packageDir, 'dist', TRANSLATIONS_DIR, relativePath);
		await fs.mkdir(path.dirname(destination), { recursive: true });
		await fs.cp(path.join(translationsDir, relativePath), destination);
	}
}
