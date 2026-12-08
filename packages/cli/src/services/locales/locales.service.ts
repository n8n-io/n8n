import type { FrontendSettings } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { InstanceSettings } from 'n8n-core';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { parseLocaleFolderName, toLocaleCode } from './locale-folder-name';

/** Folder in the static cache folder that holds the copies, and the URL path that serves them. */
export const LOCALE_CATALOGS_PATH = 'locales';

const UI_CATALOG_FILE = 'ui.json';

/** The English catalog has about 1 MB. A larger file is not a catalog of UI text. */
const MAX_UI_CATALOG_SIZE_MB = 10;

/** Keys in this namespace are for the backend. The browser must not get them. */
const BACKEND_NAMESPACE = 'backend';

const isBackendKey = (key: string) =>
	key === BACKEND_NAMESPACE || key.startsWith(`${BACKEND_NAMESPACE}.`);

type AvailableLocale = FrontendSettings['availableLocales'][number];

type UiCatalog = { fileName: string; content: string };

type Locale = { code: string; uiCatalog?: UiCatalog; isPublished: boolean };

const isFileNotFoundError = (error: unknown) =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Resolves symlinks. A path that does not exist stays as it is. */
const toRealPath = async (target: string) => {
	try {
		return await realpath(target);
	} catch {
		return path.resolve(target);
	}
};

const isSameOrInside = (target: string, folder: string) =>
	target === folder || target.startsWith(folder + path.sep);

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

		if (await this.overlapsCatalogsDir(localesDir)) {
			this.logger.warn(
				`Ignored the locales folder "${localesDir}", because it overlaps the folder "${this.catalogsDir}", where n8n writes its own files. Use a different folder. Only English is available.`,
			);
			return;
		}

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

		const realLocalesDir = await toRealPath(localesDir);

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
				uiCatalog: await this.readUiCatalog(
					code,
					path.join(folder, UI_CATALOG_FILE),
					realLocalesDir,
				),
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
		const { catalogsDir } = this;

		// The cleanup below must not delete the files of the operator. This applies also when the
		// locales folder is not in use.
		const { localesDir } = this.globalConfig.localization;
		if (localesDir !== '' && (await this.overlapsCatalogsDir(localesDir))) return;

		try {
			await rm(catalogsDir, { recursive: true, force: true });
		} catch (error) {
			this.logger.warn(
				`Could not remove the folder "${catalogsDir}" of the translation files. Each language shows English text.`,
				{ error },
			);
			return;
		}

		for (const locale of this.locales.values()) {
			if (!locale.uiCatalog) continue;

			const file = path.join(catalogsDir, locale.uiCatalog.fileName);
			try {
				await mkdir(catalogsDir, { recursive: true });
				await writeFile(file, locale.uiCatalog.content);
				locale.isPublished = true;
			} catch (error) {
				// The other languages still get their files.
				this.logger.warn(
					`Could not write the translation file "${file}". The locale "${locale.code}" shows English text.`,
					{ error },
				);
			}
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
		return this.toAvailableCode(code) !== undefined;
	}

	/**
	 * Returns the language that the editor shows to all users. With a locales folder, a configured
	 * language that is not available gives English.
	 */
	getDefaultLocale(): string {
		const { defaultLocale } = this.globalConfig.localization;

		// No locales folder is in use, so the configured value keeps its earlier behavior.
		if (!this.isLoaded) return defaultLocale;

		return this.toAvailableCode(defaultLocale) ?? 'en';
	}

	/** Returns the canonical code of an available language. */
	private toAvailableCode(code: string): string | undefined {
		const canonicalCode = toLocaleCode(code);
		const isAvailable =
			canonicalCode === 'en' || (canonicalCode !== undefined && this.locales.has(canonicalCode));

		return isAvailable ? canonicalCode : undefined;
	}

	private get catalogsDir(): string {
		return path.join(this.instanceSettings.staticCacheDir, LOCALE_CATALOGS_PATH);
	}

	private async overlapsCatalogsDir(localesDir: string): Promise<boolean> {
		const source = await toRealPath(localesDir);
		const output = await toRealPath(this.catalogsDir);

		return isSameOrInside(source, output) || isSameOrInside(output, source);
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
	private async readUiCatalog(
		code: string,
		file: string,
		realLocalesDir: string,
	): Promise<UiCatalog | undefined> {
		const skip = (reason: string, error?: unknown) => {
			this.logger.warn(
				`Skipped the translation file "${file}", because ${reason}. The locale "${code}" shows English text.`,
				error === undefined ? undefined : { error },
			);
			return undefined;
		};

		let parsed: unknown;
		try {
			// A link in the locales folder must not make n8n serve a file from a different place.
			const realFile = await realpath(file);
			if (!isSameOrInside(realFile, realLocalesDir)) {
				return skip('it is outside the locales folder');
			}

			const stats = await stat(realFile);
			if (!stats.isFile()) return skip('it is not a file');
			if (stats.size > MAX_UI_CATALOG_SIZE_MB * 1024 * 1024) {
				return skip(`it is larger than ${MAX_UI_CATALOG_SIZE_MB} MB`);
			}

			parsed = JSON.parse(await readFile(realFile, 'utf-8'));
		} catch (error) {
			if (isFileNotFoundError(error)) return undefined;

			return skip('n8n could not read it', error);
		}

		if (!isRecord(parsed)) return skip('it is not a JSON object');

		const content = JSON.stringify(
			Object.fromEntries(Object.entries(parsed).filter(([key]) => !isBackendKey(key))),
		);
		// The hash is in the file name, so a browser can keep a file until its content changes.
		const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);

		return { fileName: `${code}.${hash}.json`, content };
	}
}
