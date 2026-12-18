import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { INodeTypeDescription } from 'n8n-workflow';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import {
	DescriptionTranslator,
	toNodeTranslationFile,
	type LocaleTranslationFiles,
} from './node-translations';
import { isFileNotFoundError, readLocaleFile, type LocaleFileResult } from './read-locale-file';

const NODES_FOLDER = 'nodes';
const CREDENTIALS_FOLDER = 'credentials';
const FILE_EXTENSION = '.json';

const PACKAGE_DIST_FOLDER = 'dist';
const PACKAGE_TRANSLATIONS_FOLDER = 'translations';

/** The file of a node with much text has less than 1 MB. */
const MAX_FILE_SIZE_MB = 10;

/**
 * Volume mounts add hidden entries, for example `..data` of a Kubernetes ConfigMap. The check
 * also keeps the file of a type in the folder of its language.
 */
const isVisibleType = (type: string) =>
	type.split('/').every((segment) => segment !== '' && !segment.startsWith('.'));

/**
 * Returns the `translations` folder of the node package that holds a node or credential file. It
 * is in the closest `dist` folder above the file:
 *
 *   <package>/dist/nodes/Example/Example.node.js
 *   <package>/dist/translations/es/nodes/example.json
 *
 * The rule needs no package name and no `package.json`, so it is the same for a community
 * package, a package in the custom folder, and a folder of `N8N_CUSTOM_EXTENSIONS`. A custom
 * folder can hold more than one package, and each package has its own `dist` folder.
 *
 * The rule relies on the `dist` folder on purpose. The lint rule
 * `@n8n/community-nodes/n8n-object-validation` makes each path in `n8n.nodes` and
 * `n8n.credentials` of a node package start with `dist/`, and `n8n-node build` always writes to
 * `dist`. So a file that is not below a `dist` folder is not a part of a node package, and n8n
 * reads no package translations for it. An example is a `.node.js` file that an operator copies
 * directly into the custom folder. The operator can translate such a node with a file in the
 * locales folder.
 *
 * @param sourcePath The absolute path of the node or credential file.
 */
function getPackageTranslationsDir(sourcePath: string): string | undefined {
	const segments = path.dirname(sourcePath).split(path.sep);
	const index = segments.lastIndexOf(PACKAGE_DIST_FOLDER);
	if (index === -1) return undefined;

	return path.join(segments.slice(0, index + 1).join(path.sep), PACKAGE_TRANSLATIONS_FOLDER);
}

/** The node name without the package name, for example `example` for `CUSTOM.example`. */
const toNodeName = (type: string) => type.slice(type.indexOf('.') + 1);

type KnownTypes = Record<string, { sourcePath: string }>;

type LocaleFolder = {
	folder: string;
	/** The locales folder with its symlinks resolved. */
	realLocalesDir: string;
};

/**
 * Applies node and credential translation files to descriptions. The files come from two places:
 * the locales folder of the operator, and the `translations` folder of a node package.
 *
 * n8n applies the file of the package first, and then the file of the operator to the result. So
 * the text of the operator has priority, and the text of the package shows only where the file
 * of the operator gives no translation. n8n reads a package file only for a language that the
 * locales folder supplies.
 *
 * n8n finds a package file from the node or credential type: it uses the package that holds the
 * source file of the type (see `getPackageTranslationsDir`). So a package cannot change the text
 * of a type of a different package.
 *
 * The service holds only the folder of each language. It reads a file from disk each time a
 * caller needs it:
 * - `loadTranslator` and `loadPackageTranslator` read all files of one language, for the write
 *   of the translated type files.
 * - `translateNode` reads the files of one node type, for a request for node descriptions.
 *
 * The files do not stay in memory, because the parsed files of a full translation use more than
 * 10 MB of heap for each language. In regular mode, workflow executions use the same heap.
 *
 * The service does not watch the folder. An operator must restart n8n after a change of a file.
 * Without a restart, `translateNode` returns the new text while the type files have the old text.
 */
@Service()
export class NodeTranslationsService {
	private readonly locales = new Map<string, LocaleFolder>();

	constructor(
		private readonly logger: Logger,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
	) {}

	clear(): void {
		this.locales.clear();
	}

	/** @param realLocalesDir The locales folder with its symlinks resolved. */
	addLocale(code: string, folder: string, realLocalesDir: string): void {
		this.locales.set(code, { folder, realLocalesDir });
	}

	/** Returns false for a language that the locales folder does not supply. */
	hasLocale(code: string): boolean {
		return this.locales.has(code);
	}

	/**
	 * Reads all files of one language and returns a translator for one pass over the
	 * descriptions, or nothing for a language that the locales folder does not supply. A bad file
	 * never throws. Its node or credential type shows English text.
	 *
	 * The translator holds the parsed files of the language. The caller must release it after the
	 * pass, so that the files of more than one language are not in memory at the same time.
	 */
	async loadTranslator(code: string): Promise<DescriptionTranslator | undefined> {
		const locale = this.locales.get(code);
		if (!locale) return undefined;

		const { folder, realLocalesDir } = locale;
		const files: LocaleTranslationFiles = { nodes: new Map(), credentials: new Map() };

		const nodesDir = path.join(folder, NODES_FOLDER);
		// A node type with a package scope is in a subfolder, for example `@n8n/`.
		for (const type of await this.listTypes(nodesDir, true)) {
			const content = await this.read(path.join(nodesDir, type + FILE_EXTENSION), realLocalesDir);
			if (content) files.nodes.set(type, toNodeTranslationFile(content));
		}

		const credentialsDir = path.join(folder, CREDENTIALS_FOLDER);
		for (const type of await this.listTypes(credentialsDir, false)) {
			const content = await this.read(
				path.join(credentialsDir, type + FILE_EXTENSION),
				realLocalesDir,
			);
			if (content) files.credentials.set(type, content);
		}

		return new DescriptionTranslator(files);
	}

	/**
	 * Reads the files that the installed node packages ship for one language, and returns a
	 * translator for one pass over the descriptions. The caller applies it before the translator
	 * of `loadTranslator`. A bad file never throws. Its node or credential type shows the text of
	 * the operator, or English text.
	 *
	 * The translator is empty for a language that the locales folder does not supply.
	 */
	async loadPackageTranslator(code: string): Promise<DescriptionTranslator> {
		const files: LocaleTranslationFiles = { nodes: new Map(), credentials: new Map() };
		if (!this.locales.has(code)) return new DescriptionTranslator(files);

		// Most packages ship no translations. One check for each package prevents a read for each
		// of its types.
		const languageDirs = new Map<string, string | undefined>();
		const { knownNodes, knownCredentials } = this.loadNodesAndCredentials;

		const readAll = async (
			known: KnownTypes,
			folder: string,
			toFileName: (type: string) => string,
		): Promise<Map<string, Record<string, unknown>>> => {
			const contents = new Map<string, Record<string, unknown>>();
			// Sort, so that each main instance gets the same result.
			for (const type of Object.keys(known).sort()) {
				const translationsDir = getPackageTranslationsDir(known[type].sourcePath);
				if (translationsDir === undefined) continue;

				if (!languageDirs.has(translationsDir)) {
					languageDirs.set(translationsDir, await this.findLanguageDir(translationsDir, code));
				}
				const languageDir = languageDirs.get(translationsDir);
				const name = toFileName(type);
				if (languageDir === undefined || !isVisibleType(name)) continue;

				const file = path.join(translationsDir, code, folder, name + FILE_EXTENSION);
				const result = await readLocaleFile(file, languageDir, MAX_FILE_SIZE_MB);
				if (result.status === 'ok') contents.set(type, result.content);
				if (result.status === 'skipped') {
					// The folder above `dist` is the package.
					const packageDir = path.dirname(path.dirname(translationsDir));
					this.logger.warn(
						`Skipped the translation file "${file}" of the node package "${packageDir}", because ${result.reason}. n8n does not use its text.`,
						result.error === undefined ? undefined : { error: result.error },
					);
				}
			}
			return contents;
		};

		for (const [type, content] of await readAll(knownNodes, NODES_FOLDER, toNodeName)) {
			files.nodes.set(type, toNodeTranslationFile(content));
		}
		files.credentials = await readAll(knownCredentials, CREDENTIALS_FOLDER, (type) => type);

		return new DescriptionTranslator(files);
	}

	/**
	 * Translates one description with the files of its node type: the file of its node package,
	 * then the file of the operator. It reads no other file. Returns the description itself if
	 * the language or the node type has no file that n8n can use.
	 *
	 * @param type The full node type, for example `n8n-nodes-base.gmail`. It is the name of the
	 * file of the operator. The `name` of a description from a node class has no package prefix,
	 * so it cannot supply the file name.
	 */
	async translateNode(
		code: string,
		type: string,
		description: INodeTypeDescription,
	): Promise<INodeTypeDescription> {
		const locale = this.locales.get(code);
		if (!locale || !isVisibleType(type)) return description;

		const operatorFile = path.join(locale.folder, NODES_FOLDER, type + FILE_EXTENSION);
		// A file that n8n cannot use gets its warning when n8n writes the type files. No warning
		// here, because each request for the node would repeat it.
		const results = [
			await this.readPackageNodeFile(code, type),
			await readLocaleFile(operatorFile, locale.realLocalesDir, MAX_FILE_SIZE_MB),
		];

		let translated = description;
		for (const result of results) {
			if (result.status !== 'ok') continue;

			// The translator finds the file by the name of the description.
			const nodes = new Map([[description.name, toNodeTranslationFile(result.content)]]);
			translated = new DescriptionTranslator({ nodes, credentials: new Map() }).translateNode(
				translated,
			);
		}
		return translated;
	}

	/** Reads the file that the package of a node type ships for one language. */
	private async readPackageNodeFile(code: string, type: string): Promise<LocaleFileResult> {
		const sourcePath = this.loadNodesAndCredentials.knownNodes[type]?.sourcePath;
		const translationsDir =
			sourcePath === undefined ? undefined : getPackageTranslationsDir(sourcePath);
		const name = toNodeName(type);
		if (translationsDir === undefined || !isVisibleType(name)) return { status: 'missing' };

		const languageDir = await this.findLanguageDir(translationsDir, code);
		if (languageDir === undefined) return { status: 'missing' };

		const file = path.join(translationsDir, code, NODES_FOLDER, name + FILE_EXTENSION);
		return await readLocaleFile(file, languageDir, MAX_FILE_SIZE_MB);
	}

	/**
	 * Returns the folder of one language in the `translations` folder of a package, with its
	 * symlinks resolved, or nothing if the package has no such folder. A package in the custom
	 * folder can be a symlink, so the resolved folder is the limit for the files that n8n reads.
	 */
	private async findLanguageDir(
		translationsDir: string,
		code: string,
	): Promise<string | undefined> {
		try {
			const languageDir = await realpath(path.join(translationsDir, code));
			return (await stat(languageDir)).isDirectory() ? languageDir : undefined;
		} catch {
			return undefined;
		}
	}

	/** Returns the type of each JSON file of a folder, which is its path without the extension. */
	private async listTypes(dir: string, recursive: boolean): Promise<string[]> {
		let entries: string[];
		try {
			entries = await readdir(dir, { recursive });
		} catch (error) {
			if (!isFileNotFoundError(error)) {
				this.logger.warn(`Could not read the translations folder "${dir}".`, { error });
			}
			return [];
		}

		return (
			entries
				.filter((entry) => entry.endsWith(FILE_EXTENSION))
				.map((entry) => entry.split(path.sep).join('/').slice(0, -FILE_EXTENSION.length))
				.filter(isVisibleType)
				// Sort, so that each main instance gets the same result.
				.sort()
		);
	}

	private async read(
		file: string,
		realLocalesDir: string,
	): Promise<Record<string, unknown> | undefined> {
		const result = await readLocaleFile(file, realLocalesDir, MAX_FILE_SIZE_MB);
		if (result.status === 'ok') return result.content;

		if (result.status === 'skipped') {
			this.logger.warn(
				`Skipped the translation file "${file}", because ${result.reason}. Its text shows in English.`,
				result.error === undefined ? undefined : { error: result.error },
			);
		}
		return undefined;
	}
}
