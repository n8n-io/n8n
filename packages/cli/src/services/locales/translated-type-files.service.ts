import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { InstanceSettings, type Types } from 'n8n-core';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { writeJsonArrayFile } from '@/utils/write-json-array-file';

import { LocalesService } from './locales.service';
import { NodeTranslationsService } from './node-translations.service';
import { getPackageTranslationSources } from './package-translation-sources';

/** Folder in the static cache folder that holds the type files, and the URL path that serves them. */
export const TYPE_FILES_PATH = 'types';

export const TRANSLATED_TYPE_FILE_NAMES = ['nodes', 'credentials'] as const;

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
		if (codes.length > 0) await this.loadPackageFiles();

		for (const code of codes) {
			const translator = this.nodeTranslationsService.createTranslator(code);
			if (!translator) continue;

			try {
				await writeJsonArrayFile(this.filePath('nodes', code), nodes, (node) =>
					// A tool variant of a node has no translation of its own, and stays English.
					this.loadNodesAndCredentials.recognizesNode(node.name)
						? translator.translateNode(node)
						: node,
				);
				await writeJsonArrayFile(this.filePath('credentials', code), credentials, (credential) =>
					translator.translateCredential(credential),
				);
			} catch (error) {
				this.logger.warn(
					`Could not write the translated node descriptions of the locale "${code}".`,
					{ error },
				);
				continue;
			}

			const { unmatchedFiles, unmatchedKeys, unmatchedEnglishTexts } = translator.getSummary();
			const files = unmatchedFiles.length > 0 ? ` (${unmatchedFiles.join(', ')})` : '';
			this.logger.info(
				`Applied the node translations of the locale "${code}". Files that match no installed node or credential type: ${unmatchedFiles.length}${files}. Keys that match no parameter: ${unmatchedKeys}. English texts that match no parameter: ${unmatchedEnglishTexts}.`,
			);
		}
	}

	/**
	 * The installed packages can change before each call of `write`, so their files are read
	 * again each time.
	 */
	private async loadPackageFiles(): Promise<void> {
		try {
			await this.nodeTranslationsService.loadPackageFiles(
				getPackageTranslationSources(this.loadNodesAndCredentials.loaders),
			);
		} catch (error) {
			this.logger.warn('Could not read the translation files of the node packages.', { error });
		}
	}

	private get typesDir(): string {
		return path.join(this.instanceSettings.staticCacheDir, TYPE_FILES_PATH);
	}

	private filePath(name: (typeof TRANSLATED_TYPE_FILE_NAMES)[number], code: string): string {
		return path.join(this.typesDir, `${name}.${code}.json`);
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
