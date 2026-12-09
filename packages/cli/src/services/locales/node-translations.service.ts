import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import {
	DescriptionTranslator,
	toNodeTranslationFile,
	type LocaleTranslationFiles,
} from './node-translations';
import { isFileNotFoundError, readLocaleFile } from './read-locale-file';

const NODES_FOLDER = 'nodes';
const CREDENTIALS_FOLDER = 'credentials';
const FILE_EXTENSION = '.json';

/** The file of a node with much text has less than 1 MB. */
const MAX_FILE_SIZE_MB = 10;

/**
 * Holds the node and credential translation files of each language of the locales folder. The
 * files stay in memory, because n8n applies them again after each change of the installed nodes.
 */
@Service()
export class NodeTranslationsService {
	private readonly locales = new Map<string, LocaleTranslationFiles>();

	constructor(private readonly logger: Logger) {}

	clear(): void {
		this.locales.clear();
	}

	/**
	 * Reads the files of one language folder. A bad file never throws. Its node or credential
	 * type shows English text.
	 *
	 * @param realLocalesDir The locales folder with its symlinks resolved.
	 */
	async loadLocale(code: string, folder: string, realLocalesDir: string): Promise<void> {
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

		this.locales.set(code, files);
	}

	/**
	 * Returns a translator for one pass over the descriptions, or nothing for a language that
	 * the locales folder does not supply.
	 */
	createTranslator(code: string): DescriptionTranslator | undefined {
		const files = this.locales.get(code);
		return files ? new DescriptionTranslator(files) : undefined;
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
				.map((entry) => entry.split(path.sep))
				// Volume mounts add hidden entries, for example `..data` of a Kubernetes ConfigMap.
				.filter((segments) => segments.every((segment) => !segment.startsWith('.')))
				.map((segments) => segments.join('/').slice(0, -FILE_EXTENSION.length))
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
