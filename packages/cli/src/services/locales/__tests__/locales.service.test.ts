import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { LocalesService } from '../locales.service';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { NodeTranslationsService } from '../node-translations.service';

describe('LocalesService', () => {
	let rootDir: string;
	let localesDir: string;
	let staticCacheDir: string;
	let logger: ReturnType<typeof mock<Logger>>;

	const createService = (defaultLocale = 'en', configuredLocalesDir = '') =>
		new LocalesService(
			logger,
			mock<GlobalConfig>({ localization: { defaultLocale, localesDir: configuredLocalesDir } }),
			mock<InstanceSettings>({ staticCacheDir }),
			new NodeTranslationsService(
				logger,
				mock<LoadNodesAndCredentials>({ knownNodes: {}, knownCredentials: {} }),
			),
		);

	const writeUiCatalog = (folder: string, content: string) => {
		mkdirSync(path.join(localesDir, folder), { recursive: true });
		writeFileSync(path.join(localesDir, folder, 'ui.json'), content);
	};

	const warnings = () => logger.warn.mock.calls.map(([message]) => message);

	const publishedFiles = () => {
		const catalogsDir = path.join(staticCacheDir, 'locales');
		return existsSync(catalogsDir) ? readdirSync(catalogsDir) : [];
	};

	beforeEach(() => {
		rootDir = mkdtempSync(path.join(tmpdir(), 'n8n-locales-test-'));
		localesDir = path.join(rootDir, 'locales');
		staticCacheDir = path.join(rootDir, 'cache');
		mkdirSync(localesDir);
		logger = mock<Logger>();
	});

	afterEach(() => {
		rmSync(rootDir, { recursive: true, force: true });
	});

	it('offers only English before a locales folder is loaded', async () => {
		const service = createService();

		await service.removeCopies();

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(service.isAvailable('en')).toBe(true);
		expect(service.isAvailable('de')).toBe(false);
		expect(publishedFiles()).toEqual([]);
	});

	it('publishes the UI catalog of each language folder', async () => {
		writeUiCatalog('de', '{"generic.save":"Speichern"}');
		writeUiCatalog('es', '{"generic.save":"Guardar"}');
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([
			{ code: 'en' },
			{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
			{ code: 'es', uiCatalogUrl: 'locales/es.db55cf118bb84659.json' },
		]);
		expect(
			readFileSync(path.join(staticCacheDir, 'locales/de.6fa8ce5ab2f85192.json'), 'utf-8'),
		).toBe('{"generic.save":"Speichern"}');
		expect(warnings()).toEqual([]);
	});

	it('gives a catalog a new URL only when its content changes', async () => {
		const urlOf = async (content: string) => {
			writeUiCatalog('de', content);
			const service = createService();
			await service.loadFromDir(localesDir);
			return service.getAvailableLocales()[1].uiCatalogUrl;
		};

		expect(await urlOf('{"generic.save":"Speichern"}')).toBe('locales/de.6fa8ce5ab2f85192.json');
		expect(await urlOf('{\n\t"generic.save": "Speichern"\n}\n')).toBe(
			'locales/de.6fa8ce5ab2f85192.json',
		);
		expect(await urlOf('{"generic.save":"Sichern"}')).not.toBe('locales/de.6fa8ce5ab2f85192.json');
	});

	it('removes the copies of an earlier start', async () => {
		writeUiCatalog('de', '{"generic.save":"Speichern"}');
		const first = createService();
		await first.loadFromDir(localesDir);
		expect(publishedFiles()).toEqual(['de.6fa8ce5ab2f85192.json']);

		await createService().removeCopies();

		expect(publishedFiles()).toEqual([]);
	});

	it('stays English-only and warns when the locales folder does not exist', async () => {
		const missingDir = path.join(rootDir, 'missing');
		const service = createService();

		await service.loadFromDir(missingDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(warnings()).toEqual([
			`Could not read the locales folder "${missingDir}". Only English is available.`,
		]);
	});

	it('skips a folder with a name that is not a language tag and suggests the correct form', async () => {
		writeUiCatalog('pt_BR', '{}');
		writeUiCatalog('german', '{}');
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(warnings()).toEqual([
			`Skipped the locale folder "${path.join(localesDir, 'german')}", because "german" is not a language tag. Use a language tag, for example "de", "es" or "pt-BR".`,
			`Skipped the locale folder "${path.join(localesDir, 'pt_BR')}", because "pt_BR" is not a language tag. Rename it to "pt-BR".`,
		]);
	});

	it('accepts a folder name that is not canonical with the canonical code', async () => {
		writeUiCatalog('pt-br', '{"generic.save":"Salvar"}');
		const service = createService('pt-br');

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([
			{ code: 'en' },
			{ code: 'pt-BR', uiCatalogUrl: 'locales/pt-BR.6dd67c0a2ba80721.json' },
		]);
		expect(service.getDefaultLocale()).toBe('pt-BR');
		expect(warnings()).toEqual([
			`The locale folder "${path.join(localesDir, 'pt-br')}" supplies the locale "pt-BR". Rename it to "pt-BR".`,
		]);
	});

	it('accepts a folder name without a known language name and warns', async () => {
		mkdirSync(path.join(localesDir, 'xx'));
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'xx' }]);
		expect(warnings()).toEqual([
			`The locale folder "${path.join(localesDir, 'xx')}" supplies the locale "xx", which has no known language name. Make sure that the folder name is correct.`,
		]);
	});

	it('ignores a folder with the name of the built-in English locale', async () => {
		writeUiCatalog('en', '{"generic.save":"Store"}');
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(publishedFiles()).toEqual([]);
		expect(warnings()).toEqual([
			`Ignored the locale folder "${path.join(localesDir, 'en')}", because English is built in.`,
		]);
	});

	it('keeps the first folder when two folders supply the same locale', async () => {
		writeUiCatalog('PT-BR', '{"generic.save":"Primeiro"}');
		writeUiCatalog('pt-BR', '{"generic.save":"Segundo"}');
		// Skip on a file system that ignores letter case, where the two names are one folder.
		if (readdirSync(localesDir).length !== 2) return;
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales().map(({ code }) => code)).toEqual(['en', 'pt-BR']);
		expect(readFileSync(path.join(staticCacheDir, 'locales', publishedFiles()[0]), 'utf-8')).toBe(
			'{"generic.save":"Primeiro"}',
		);
	});

	it('skips files and hidden entries without a warning, and follows a symlink to a folder', async () => {
		writeFileSync(path.join(localesDir, 'README.md'), 'notes');
		mkdirSync(path.join(localesDir, '..data'));
		// A volume mount can make each folder a link to a hidden folder of the same mount.
		const target = path.join(localesDir, '..data', 'de');
		mkdirSync(target);
		writeFileSync(path.join(target, 'ui.json'), '{"generic.save":"Speichern"}');
		symlinkSync(target, path.join(localesDir, 'de'));
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([
			{ code: 'en' },
			{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
		]);
		expect(warnings()).toEqual([]);
	});

	it('offers a language without a ui.json file, with no catalog and no warning', async () => {
		mkdirSync(path.join(localesDir, 'de'));
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'de' }]);
		expect(warnings()).toEqual([]);
	});

	it.each([
		[
			'not valid JSON',
			'{"generic.save":',
			'Skipped the translation file "%s", because n8n could not read it. The locale "de" shows English text.',
		],
		[
			'a JSON array',
			'["Speichern"]',
			'Skipped the translation file "%s", because it is not a JSON object. The locale "de" shows English text.',
		],
	])(
		'offers a language with no catalog and names the file when ui.json is %s',
		async (_, content, warning) => {
			writeUiCatalog('de', content);
			const service = createService();

			await service.loadFromDir(localesDir);

			expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'de' }]);
			expect(warnings()).toEqual([warning.replace('%s', path.join(localesDir, 'de', 'ui.json'))]);
		},
	);

	it.each([
		[
			'a link to a file outside the locales folder',
			(file: string) => {
				const outsideFile = path.join(rootDir, 'outside.json');
				writeFileSync(outsideFile, '{"generic.save":"Speichern"}');
				symlinkSync(outsideFile, file);
			},
			'it is outside the folder of the translation files',
		],
		['a folder', (file: string) => mkdirSync(file), 'it is not a file'],
		[
			'larger than the size limit',
			(file: string) => {
				writeFileSync(file, '{}');
				truncateSync(file, 10 * 1024 * 1024 + 1);
			},
			'it is larger than 10 MB',
		],
	])('does not publish a ui.json that is %s', async (_, createUiJson, reason) => {
		const file = path.join(localesDir, 'de', 'ui.json');
		mkdirSync(path.dirname(file));
		createUiJson(file);
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'de' }]);
		expect(publishedFiles()).toEqual([]);
		expect(warnings()).toEqual([
			`Skipped the translation file "${file}", because ${reason}. The locale "de" shows English text.`,
		]);
	});

	it('does not publish the ui.json of a language folder that links outside the locales folder', async () => {
		const outsideFolder = path.join(rootDir, 'outside-de');
		mkdirSync(outsideFolder);
		writeFileSync(path.join(outsideFolder, 'ui.json'), '{"generic.save":"Speichern"}');
		symlinkSync(outsideFolder, path.join(localesDir, 'de'));
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'de' }]);
		expect(publishedFiles()).toEqual([]);
	});

	it('still publishes the other languages when the copy of one language cannot be written', async () => {
		// A valid language tag that makes the name of the copy too long for the file system.
		const longCode = `de-x-${Array.from({ length: 27 }, () => 'abcdefgh').join('-')}`;
		writeUiCatalog(longCode, '{"generic.save":"Speichern"}');
		writeUiCatalog('es', '{"generic.save":"Guardar"}');
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([
			{ code: 'en' },
			{ code: longCode },
			{ code: 'es', uiCatalogUrl: 'locales/es.db55cf118bb84659.json' },
		]);
		expect(publishedFiles()).toEqual(['es.db55cf118bb84659.json']);
		expect(warnings()).toContain(
			`Could not write the translation file "${path.join(staticCacheDir, 'locales', `${longCode}.6fa8ce5ab2f85192.json`)}". The locale "${longCode}" shows English text.`,
		);
	});

	it('offers the languages with no catalog URL when the copies cannot be written', async () => {
		writeUiCatalog('de', '{"generic.save":"Speichern"}');
		// A file in place of the folder, so that no user can write below it.
		writeFileSync(staticCacheDir, '');
		const service = createService();

		await service.loadFromDir(localesDir);

		expect(service.getAvailableLocales()).toEqual([{ code: 'en' }, { code: 'de' }]);
		expect(warnings()).toEqual([
			`Could not remove the folder "${path.join(staticCacheDir, 'locales')}" of the translation files. Each language shows English text.`,
		]);
	});

	describe('with a locales folder that overlaps the folder of the copies', () => {
		it.each([
			['is the folder of the copies', () => path.join(staticCacheDir, 'locales')],
			['is inside the folder of the copies', () => path.join(staticCacheDir, 'locales', 'source')],
			['contains the folder of the copies', () => staticCacheDir],
		])('keeps the files of the operator and offers only English when it %s', async (_, getDir) => {
			const overlappingDir = getDir();
			const operatorFile = path.join(overlappingDir, 'de', 'ui.json');
			const fileOfEarlierStart = path.join(staticCacheDir, 'locales', 'fr.ffffffffffffffff.json');
			mkdirSync(path.dirname(operatorFile), { recursive: true });
			writeFileSync(operatorFile, '{"generic.save":"Speichern"}');
			mkdirSync(path.dirname(fileOfEarlierStart), { recursive: true });
			writeFileSync(fileOfEarlierStart, '{}');
			const service = createService('de', overlappingDir);

			await service.loadFromDir(overlappingDir);

			expect(readFileSync(operatorFile, 'utf-8')).toBe('{"generic.save":"Speichern"}');
			expect(existsSync(fileOfEarlierStart)).toBe(true);
			expect(service.getAvailableLocales()).toEqual([{ code: 'en' }]);
			expect(service.getDefaultLocale()).toBe('en');
			expect(warnings()).toEqual([
				`Ignored the locales folder "${overlappingDir}", because it overlaps the folder "${path.join(staticCacheDir, 'locales')}", where n8n writes its own files. Use a different folder. Only English is available.`,
			]);
		});

		it('keeps the files of the operator when the locales folder is not in use', async () => {
			const overlappingDir = path.join(staticCacheDir, 'locales');
			const operatorFile = path.join(overlappingDir, 'de', 'ui.json');
			mkdirSync(path.dirname(operatorFile), { recursive: true });
			writeFileSync(operatorFile, '{"generic.save":"Speichern"}');

			await createService('en', overlappingDir).removeCopies();

			expect(readFileSync(operatorFile, 'utf-8')).toBe('{"generic.save":"Speichern"}');
		});
	});

	describe('getDefaultLocale', () => {
		it('returns the configured value unchanged when no locales folder is loaded', () => {
			expect(createService('fr').getDefaultLocale()).toBe('fr');
		});

		it.each([
			['de', 'de'],
			['en', 'en'],
			['fr', 'en'],
			['not a tag', 'en'],
		])(
			'with a loaded folder, resolves the configured value "%s" to "%s"',
			async (configured, expected) => {
				mkdirSync(path.join(localesDir, 'de'));
				const service = createService(configured);

				await service.loadFromDir(localesDir);

				expect(service.getDefaultLocale()).toBe(expected);
			},
		);

		it('returns English when the locales folder could not be read', async () => {
			const service = createService('de');

			await service.loadFromDir(path.join(rootDir, 'missing'));

			expect(service.getDefaultLocale()).toBe('en');
		});
	});

	describe('resolveLocale', () => {
		it.each([
			['an available language', 'es', 'es'],
			['an available language in a different letter case', 'ES', 'es'],
			['English', 'en', 'en'],
			['a language that is not available', 'fr', 'de'],
			['no language', undefined, 'de'],
		])('for %s (%s) returns "%s"', async (_case, userLocale, expected) => {
			mkdirSync(path.join(localesDir, 'de'));
			mkdirSync(path.join(localesDir, 'es'));
			const service = createService('de');

			await service.loadFromDir(localesDir);

			expect(service.resolveLocale(userLocale)).toBe(expected);
		});
	});
});
