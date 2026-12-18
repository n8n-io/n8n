import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { InstanceSettings, type Types } from 'n8n-core';
import { access, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { writeJsonArrayFile } from '@/utils/write-json-array-file';

import { LocalesService } from './locales.service';
import { NodeTranslationsService } from './node-translations.service';

/** Folder in the static cache folder that holds the type files, and the URL path that serves them. */
export const TYPE_FILES_PATH = 'types';

export const TRANSLATED_TYPE_FILE_NAMES = ['nodes', 'credentials'] as const;

type TranslatedTypeFileName = (typeof TRANSLATED_TYPE_FILE_NAMES)[number];

// The pattern has only the names of the constant above, and no text from a request or a user.
// The rule cannot see this, because it does not follow an array literal or `join`.
// eslint-disable-next-line n8n-local-rules/no-dynamic-regexp -- the pattern is constant
const TRANSLATED_TYPE_FILE_PATTERN = new RegExp(
	`^(?:${TRANSLATED_TYPE_FILE_NAMES.join('|')})\\.(.+)\\.json$`,
);

/**
 * Writes one translated copy of the node and credential type files for each language of the
 * locales folder. The editor loads the copy of one language in place of the English files.
 */
@Service()
export class TranslatedTypeFilesService {
	constructor(
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly localesService: LocalesService,
		private readonly nodeTranslationsService: NodeTranslationsService,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
	) {}

	/**
	 * Writes the copies next to the English type files, which must exist already. A language
	 * that fails never stops the other languages.
	 */
	async write({ nodes, credentials }: Types): Promise<void> {
		const codes = this.localesService
			.getAvailableLocales()
			.map(({ code }) => code)
			.filter((code) => code !== 'en');

		await this.removeStaleFiles(codes);

		for (const code of codes) {
			// The translator holds the files of one language, and only until the end of this pass.
			const translator = await this.nodeTranslationsService.loadTranslator(code);
			if (!translator) continue;
			// The file of a node package applies first. The file of the operator applies to its
			// result, so the text of the operator has priority.
			const packageTranslator = await this.nodeTranslationsService.loadPackageTranslator(code);

			try {
				await writeJsonArrayFile(this.filePath('nodes', code), nodes, (node) =>
					// A tool variant of a node has no file of its own on disk, and stays English.
					this.loadNodesAndCredentials.recognizesNode(node.name)
						? translator.translateNode(packageTranslator.translateNode(node))
						: node,
				);
				await writeJsonArrayFile(this.filePath('credentials', code), credentials, (credential) =>
					translator.translateCredential(packageTranslator.translateCredential(credential)),
				);
			} catch (error) {
				this.logger.warn(
					`Could not write the translated node descriptions of the locale "${code}". Its node and credential text shows in English.`,
					{ error },
				);
				await this.removeFiles(code);
				continue;
			}

			const { unmatchedFiles, unmatchedKeys } = translator.getSummary();
			const files = unmatchedFiles.length > 0 ? ` (${unmatchedFiles.join(', ')})` : '';
			const packageKeys = packageTranslator.getSummary().unmatchedKeys;
			this.logger.info(
				`Applied the node translations of the locale "${code}". Files that match no installed node or credential type: ${unmatchedFiles.length}${files}. Keys that match no parameter: ${unmatchedKeys}. Keys in files of node packages that match no parameter: ${packageKeys}.`,
			);
		}
	}

	/**
	 * Finds the type file that the server sends for a language of a request. The result is a path
	 * relative to the static cache folder, or `undefined` if the instance does not have the
	 * language. English has no copy, because its files are the type files without a language code.
	 *
	 * A language has no copy after a failed write. The result is then the English file, so that
	 * the editor stays usable.
	 */
	async findFileToServe(
		name: TranslatedTypeFileName,
		requestedCode: string,
	): Promise<string | undefined> {
		const locale = this.localesService
			.getAvailableLocales()
			.find(({ code }) => code !== 'en' && code === requestedCode);
		if (!locale) return undefined;

		// The path has the code of the instance, and not the text of the request.
		const hasCopy = await access(this.filePath(name, locale.code)).then(
			() => true,
			() => false,
		);
		return `${TYPE_FILES_PATH}/${name}${hasCopy ? `.${locale.code}` : ''}.json`;
	}

	private get typesDir(): string {
		return path.join(this.instanceSettings.staticCacheDir, TYPE_FILES_PATH);
	}

	private filePath(name: TranslatedTypeFileName, code: string): string {
		return path.join(this.typesDir, `${name}.${code}.json`);
	}

	/**
	 * Removes the copies of a language after a failed write, because a copy can be incomplete.
	 * The server then serves the English files for the language.
	 */
	private async removeFiles(code: string): Promise<void> {
		for (const name of TRANSLATED_TYPE_FILE_NAMES) {
			const file = this.filePath(name, code);
			try {
				await rm(file, { force: true });
			} catch (error) {
				this.logger.warn(`Could not remove the incomplete file "${file}".`, { error });
			}
		}
	}

	/** Removes the copies of a language that is not available any more. */
	private async removeStaleFiles(codes: string[]): Promise<void> {
		try {
			for (const fileName of await readdir(this.typesDir)) {
				const code = TRANSLATED_TYPE_FILE_PATTERN.exec(fileName)?.[1];
				if (code === undefined || codes.includes(code)) continue;

				await rm(path.join(this.typesDir, fileName), { force: true });
			}
		} catch (error) {
			this.logger.warn(`Could not remove old translated files from "${this.typesDir}".`, {
				error,
			});
		}
	}
}
