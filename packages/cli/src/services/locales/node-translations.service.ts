import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { toLocaleCode } from './locale-folder-name';
import {
	DescriptionTranslator,
	mergeTranslationFiles,
	parsePackageTranslationFile,
	toNodeTranslationFile,
	type LocaleTranslationFiles,
} from './node-translations';
import type { PackageTranslationSource } from './package-translation-sources';
import { isFileNotFoundError, readLocaleFile } from './read-locale-file';

const NODES_FOLDER = 'nodes';
const CREDENTIALS_FOLDER = 'credentials';
const PACKAGE_TRANSLATIONS_FOLDER = 'translations';
const FILE_EXTENSION = '.json';

/** The file of a node with much text has less than 1 MB. A package file holds all its nodes. */
const MAX_FILE_SIZE_MB = 10;

/**
 * Holds the node and credential translations of each language of the locales folder: the files
 * of the operator, and the files that the node packages ship. The files stay in memory, because
 * a description request needs them.
 */
@Service()
export class NodeTranslationsService {
	private readonly operatorFiles = new Map<string, LocaleTranslationFiles>();

	private packageFiles = new Map<string, LocaleTranslationFiles>();

	constructor(private readonly logger: Logger) {}

	clear(): void {
		this.operatorFiles.clear();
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

		this.operatorFiles.set(code, files);
	}

	/**
	 * Reads the translation files of the node packages again, for each language that the locales
	 * folder supplies. A bad file never throws. The text of its package shows in English.
	 */
	async loadPackageFiles(sources: PackageTranslationSource[]): Promise<void> {
		const packageFiles = new Map<string, LocaleTranslationFiles>();

		for (const source of sources) {
			const dir = path.join(source.distDir, PACKAGE_TRANSLATIONS_FOLDER);
			for (const name of await this.listTypes(dir, false)) {
				// The name of a file follows the rule for the name of a language folder.
				const code = toLocaleCode(name);
				if (code === undefined || !this.operatorFiles.has(code)) continue;

				const file = path.join(dir, name + FILE_EXTENSION);
				const translations = await this.readPackageFile(file, source);
				if (!translations) continue;

				const files = packageFiles.get(code) ?? { nodes: new Map(), credentials: new Map() };
				packageFiles.set(code, files);
				const ignored: string[] = [];

				for (const [nodeName, entry] of translations.nodes) {
					if (source.nodeNames.has(nodeName)) {
						files.nodes.set(`${source.packageName}.${nodeName}`, entry);
					} else {
						ignored.push(`${NODES_FOLDER}.${nodeName}`);
					}
				}
				for (const [credentialName, entry] of translations.credentials) {
					if (source.credentialNames.has(credentialName)) {
						files.credentials.set(credentialName, entry);
					} else {
						ignored.push(`${CREDENTIALS_FOLDER}.${credentialName}`);
					}
				}

				if (ignored.length > 0) {
					this.logger.warn(
						`Ignored entries of the translation file "${file}" of the package "${source.packageName}", because the package does not declare them: ${ignored.join(', ')}.`,
					);
				}
			}
		}

		// One assignment, so that a request during the load never gets a part of the files.
		this.packageFiles = packageFiles;
	}

	/**
	 * Returns a translator for one pass over the descriptions, or nothing for a language that
	 * the locales folder does not supply.
	 */
	createTranslator(code: string): DescriptionTranslator | undefined {
		const operatorFiles = this.operatorFiles.get(code);
		if (!operatorFiles) return undefined;

		const packageFiles = this.packageFiles.get(code);
		return new DescriptionTranslator(
			packageFiles ? mergeTranslationFiles(operatorFiles, packageFiles) : operatorFiles,
		);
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

	private async readPackageFile(
		file: string,
		{ packageName, distDir }: PackageTranslationSource,
	): Promise<LocaleTranslationFiles | undefined> {
		const origin = ` of the package "${packageName}"`;

		let realDistDir: string;
		try {
			// A custom folder can hold a link to the package.
			realDistDir = await realpath(distDir);
		} catch (error) {
			this.logSkippedFile(file, origin, 'n8n could not read it', error);
			return undefined;
		}

		const content = await this.read(file, realDistDir, origin);
		if (!content) return undefined;

		const translations = parsePackageTranslationFile(content);
		if (typeof translations === 'string') {
			this.logSkippedFile(file, origin, translations);
			return undefined;
		}
		return translations;
	}

	private async read(
		file: string,
		realRootDir: string,
		origin = '',
	): Promise<Record<string, unknown> | undefined> {
		const result = await readLocaleFile(file, realRootDir, MAX_FILE_SIZE_MB);
		if (result.status === 'ok') return result.content;

		if (result.status === 'skipped') {
			this.logSkippedFile(file, origin, result.reason, result.error);
		}
		return undefined;
	}

	private logSkippedFile(file: string, origin: string, reason: string, error?: unknown): void {
		this.logger.warn(
			`Skipped the translation file "${file}"${origin}, because ${reason}. Its text shows in English.`,
			error === undefined ? undefined : { error },
		);
	}
}
