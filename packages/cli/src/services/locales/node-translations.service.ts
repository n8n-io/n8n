import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { INodeTypeDescription } from 'n8n-workflow';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import {
	DescriptionTranslator,
	NodeTranslator,
	toNodeTranslationFile,
	type LocaleTranslationFiles,
} from './node-translations';
import { PackageTranslationsService } from './package-translations.service';
import { isFileNotFoundError, readLocaleFile, type LocaleFileResult } from './read-locale-file';

const NODES_FOLDER = 'nodes';
const CREDENTIALS_FOLDER = 'credentials';
const FILE_EXTENSION = '.json';

/** The file of a node with much text has less than 1 MB. */
const MAX_FILE_SIZE_MB = 10;

/**
 * Volume mounts add hidden entries, for example `..data` of a Kubernetes ConfigMap. The check
 * also keeps the file of a type in the folder of its language.
 */
const isVisibleType = (type: string) =>
	type.split('/').every((segment) => segment !== '' && !segment.startsWith('.'));

type LocaleFolder = {
	folder: string;
	/** The locales folder with its symlinks resolved. */
	realLocalesDir: string;
};

/**
 * Applies node and credential translation files to descriptions. The files come from two places:
 * the locales folder of the operator, and the installed node packages
 * (`PackageTranslationsService`). `NodeTranslator` gives the priority between them. n8n reads a
 * package file only for a language that the locales folder supplies.
 *
 * The service holds only the folder of each language. It reads a file from disk each time a
 * caller needs it:
 * - `loadTranslator` reads all files of one language, for the write of the translated type files.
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
		private readonly packageTranslationsService: PackageTranslationsService,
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
	async loadTranslator(code: string): Promise<NodeTranslator | undefined> {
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

		return new NodeTranslator(
			new DescriptionTranslator(await this.packageTranslationsService.loadFiles(code)),
			new DescriptionTranslator(files),
		);
	}

	/**
	 * Translates one description with the files of its node type: the file of its node package
	 * and the file of the operator. It reads no other file. Returns the description itself if the
	 * language or the node type has no file that n8n can use.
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

		const file = path.join(locale.folder, NODES_FOLDER, type + FILE_EXTENSION);
		// A file that n8n cannot use gets its warning in `loadTranslator`, when n8n writes the type
		// files. No warning here, because each request for the node would repeat it.
		const packageResult = await this.packageTranslationsService.readNodeFile(code, type);
		const operatorResult = await readLocaleFile(file, locale.realLocalesDir, MAX_FILE_SIZE_MB);

		// The translator finds the file by the name of the description. A translator without a
		// file returns the description itself.
		const toTranslator = (result: LocaleFileResult) =>
			new DescriptionTranslator({
				nodes: new Map(
					result.status === 'ok' ? [[description.name, toNodeTranslationFile(result.content)]] : [],
				),
				credentials: new Map(),
			});

		return new NodeTranslator(
			toTranslator(packageResult),
			toTranslator(operatorResult),
		).translateNode(description);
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
