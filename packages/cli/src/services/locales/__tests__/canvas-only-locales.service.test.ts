import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { CanvasOnlyLocalesService } from '../canvas-only-locales.service';
import { LocalesService } from '../locales.service';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { NodeTranslationsService } from '../node-translations.service';

describe('CanvasOnlyLocalesService', () => {
	let rootDir: string;
	let localesDir: string;
	let staticCacheDir: string;
	let logger: ReturnType<typeof mock<Logger>>;

	const createServices = (config: {
		canvasOnly: boolean;
		localesDir: string;
		defaultLocale: string;
	}) => {
		const globalConfig = mock<GlobalConfig>({
			canvasOnly: { enabled: config.canvasOnly },
			localization: { localesDir: config.localesDir, defaultLocale: config.defaultLocale },
		});
		const localesService = new LocalesService(
			logger,
			globalConfig,
			mock<InstanceSettings>({ staticCacheDir }),
			new NodeTranslationsService(
				logger,
				mock<LoadNodesAndCredentials>({ knownNodes: {}, knownCredentials: {} }),
			),
		);
		return {
			localesService,
			service: new CanvasOnlyLocalesService(logger, globalConfig, localesService),
		};
	};

	const warnings = () => logger.warn.mock.calls.map(([message]) => message);

	beforeEach(() => {
		rootDir = mkdtempSync(path.join(tmpdir(), 'n8n-canvas-only-locales-test-'));
		localesDir = path.join(rootDir, 'locales');
		staticCacheDir = path.join(rootDir, 'cache');
		mkdirSync(path.join(localesDir, 'de'), { recursive: true });
		writeFileSync(path.join(localesDir, 'de', 'ui.json'), '{"generic.save":"Speichern"}');
		// A copy that an earlier start wrote.
		mkdirSync(path.join(staticCacheDir, 'locales'), { recursive: true });
		writeFileSync(path.join(staticCacheDir, 'locales', 'fr.ffffffffffffffff.json'), '{}');
		logger = mock<Logger>();
	});

	afterEach(() => {
		rmSync(rootDir, { recursive: true, force: true });
	});

	it('offers the languages of the locales folder in canvas-only mode', async () => {
		const { service, localesService } = createServices({
			canvasOnly: true,
			localesDir,
			defaultLocale: 'de',
		});

		await service.init();

		expect(localesService.getAvailableLocales()).toEqual([
			{ code: 'en' },
			{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
		]);
		expect(localesService.getDefaultLocale()).toBe('de');
		expect(existsSync(path.join(staticCacheDir, 'locales', 'fr.ffffffffffffffff.json'))).toBe(
			false,
		);
		expect(warnings()).toEqual([]);
	});

	it('ignores the locales folder with one warning outside canvas-only mode', async () => {
		const { service, localesService } = createServices({
			canvasOnly: false,
			localesDir,
			defaultLocale: 'de',
		});

		await service.init();

		expect(localesService.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(localesService.getDefaultLocale()).toBe('de');
		expect(existsSync(path.join(staticCacheDir, 'locales'))).toBe(false);
		expect(warnings()).toEqual([
			'Ignored N8N_LOCALES_DIR, because it has an effect only when N8N_CANVAS_ONLY is true.',
		]);
	});

	it('logs nothing and removes old copies when no locales folder is configured', async () => {
		const { service, localesService } = createServices({
			canvasOnly: true,
			localesDir: '',
			defaultLocale: 'de',
		});

		await service.init();

		expect(localesService.getAvailableLocales()).toEqual([{ code: 'en' }]);
		expect(localesService.getDefaultLocale()).toBe('de');
		expect(existsSync(path.join(staticCacheDir, 'locales'))).toBe(false);
		expect(warnings()).toEqual([]);
	});

	it('shows English and warns when the default locale is not available', async () => {
		const { service, localesService } = createServices({
			canvasOnly: true,
			localesDir,
			defaultLocale: 'fr',
		});

		await service.init();

		expect(localesService.getDefaultLocale()).toBe('en');
		expect(warnings()).toEqual([
			'The default locale "fr" is not available. The editor shows English. Available locales: en, de.',
		]);
	});
});
