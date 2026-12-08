import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { InstanceSettings } from 'n8n-core';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { parseLocaleFolderName, toLocaleCode } from './locale-folder-name';

/** Folder in the static cache folder that holds the copies, and the URL path that serves them. */
export const LOCALE_CATALOGS_PATH = 'locales';

const UI_CATALOG_FILE = 'ui.json';

/** Keys with this prefix are for the backend. The browser must not get them. */
const BACKEND_KEY_PREFIX = 'backend.';

export type AvailableLocale = {
	code: string;
	/** URL of the UI catalog, relative to the n8n base URL. A locale without a catalog has none. */
	uiCatalogUrl?: string;
};

type UiCatalog = { fileName: string; content: string };

type Locale = { code: string; uiCatalog?: UiCatalog; isPublished: boolean };

const isFileNotFoundError = (error: unknown) =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

/**
 * Holds the languages that the operator supplies in a locales folder. English is always
 * available and has no folder.
 */
@Service()
export class LocalesService {
	private readonly locales = new Map<string, Locale>();

	private isLoaded = false;

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly instanceSettings: InstanceSettings,
	) {}

	/** Reads the languages of a locales folder. A bad folder or file never throws. */
	async loadFromDir(localesDir: string): Promise<void> {
		this.isLoaded = true;
		this.locales.clear();

		let names: string[];
		try {
			names = await readdir(localesDir);
		} catch (error) {
			this.logger.warn(
				`Could not read the locales folder "${localesDir}". Only English is available.`,
				{ error },
			);
			return;
		}

		// Sort, so that each main instance gets the same result.
		for (const name of names.sort()) {
			// Volume mounts add hidden entries, for example `..data` of a Kubernetes ConfigMap.
			if (name.startsWith('.')) continue;

			const folder = path.join(localesDir, name);
			if (!(await this.isDirectory(folder))) continue;

			const code = this.toCode(name, folder);
			if (code === undefined) continue;

			if (this.locales.has(code)) {
				this.logger.warn(
					`Skipped the locale folder "${folder}", because another folder already supplies the locale "${code}".`,
				);
				continue;
			}

			this.locales.set(code, {
				code,
				uiCatalog: await this.readUiCatalog(code, path.join(folder, UI_CATALOG_FILE)),
				isPublished: false,
			});
		}

		this.logger.debug(`Loaded locales from "${localesDir}"`, { codes: [...this.locales.keys()] });
	}

	/**
	 * Writes the copies that the server serves. Removes the copies of an earlier start first, so
	 * that a removed language or an old file is not served.
	 */
	async publish(): Promise<void> {
		const catalogsDir = path.join(this.instanceSettings.staticCacheDir, LOCALE_CATALOGS_PATH);

		try {
			await rm(catalogsDir, { recursive: true, force: true });

			const locales = [...this.locales.values()].filter(({ uiCatalog }) => uiCatalog);
			if (locales.length === 0) return;

			await mkdir(catalogsDir, { recursive: true });
			for (const locale of locales) {
				if (!locale.uiCatalog) continue;
				await writeFile(
					path.join(catalogsDir, locale.uiCatalog.fileName),
					locale.uiCatalog.content,
				);
				locale.isPublished = true;
			}
		} catch (error) {
			this.logger.warn(
				`Could not write the translation files to "${catalogsDir}". The affected languages show English text.`,
				{ error },
			);
		}
	}

	getAvailableLocales(): AvailableLocale[] {
		return [
			{ code: 'en' },
			...[...this.locales.values()].map(({ code, uiCatalog, isPublished }) =>
				uiCatalog && isPublished
					? { code, uiCatalogUrl: `${LOCALE_CATALOGS_PATH}/${uiCatalog.fileName}` }
					: { code },
			),
		];
	}

	/** Accepts a code in any letter case, for example `pt-br` for the locale `pt-BR`. */
	isAvailable(code: string): boolean {
		const canonicalCode = toLocaleCode(code);
		return (
			canonicalCode === 'en' || (canonicalCode !== undefined && this.locales.has(canonicalCode))
		);
	}

	/**
	 * Returns the language that the editor shows to all users. With a locales folder, a configured
	 * language that is not available gives English.
	 */
	getDefaultLocale(): string {
		const { defaultLocale } = this.globalConfig.localization;

		// No locales folder is in use, so the configured value keeps its earlier behavior.
		if (!this.isLoaded) return defaultLocale;

		return this.isAvailable(defaultLocale) ? (toLocaleCode(defaultLocale) ?? 'en') : 'en';
	}

	/** Follows symlinks, because some volume mounts make each folder a symlink. */
	private async isDirectory(folder: string): Promise<boolean> {
		try {
			return (await stat(folder)).isDirectory();
		} catch {
			return false;
		}
	}

	private toCode(name: string, folder: string): string | undefined {
		const parsed = parseLocaleFolderName(name);

		if (parsed.status === 'malformed') {
			const hint = parsed.suggestion
				? `Rename it to "${parsed.suggestion}".`
				: 'Use a language tag, for example "de", "es" or "pt-BR".';
			this.logger.warn(
				`Skipped the locale folder "${folder}", because "${name}" is not a language tag. ${hint}`,
			);
			return undefined;
		}

		if (parsed.status === 'english') {
			this.logger.warn(`Ignored the locale folder "${folder}", because English is built in.`);
			return undefined;
		}

		if (!parsed.isCanonical) {
			this.logger.warn(
				`The locale folder "${folder}" supplies the locale "${parsed.code}". Rename it to "${parsed.code}".`,
			);
		}
		if (!parsed.hasDisplayName) {
			this.logger.warn(
				`The locale folder "${folder}" supplies the locale "${parsed.code}", which has no known language name. Make sure that the folder name is correct.`,
			);
		}

		return parsed.code;
	}

	/** Returns nothing for a missing or bad file. The language then shows English text. */
	private async readUiCatalog(code: string, file: string): Promise<UiCatalog | undefined> {
		let parsed: unknown;
		try {
			parsed = JSON.parse(await readFile(file, 'utf-8'));
		} catch (error) {
			if (isFileNotFoundError(error)) return undefined;

			this.logger.warn(
				`Could not read the translation file "${file}". The locale "${code}" shows English text.`,
				{ error },
			);
			return undefined;
		}

		if (!isRecord(parsed)) {
			this.logger.warn(
				`The translation file "${file}" is not a JSON object. The locale "${code}" shows English text.`,
			);
			return undefined;
		}

		const content = JSON.stringify(
			Object.fromEntries(
				Object.entries(parsed).filter(([key]) => !key.startsWith(BACKEND_KEY_PREFIX)),
			),
		);
		// The hash is in the file name, so a browser can keep a file until its content changes.
		const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);

		return { fileName: `${code}.${hash}.json`, content };
	}
}
