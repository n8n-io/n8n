import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';

import { LocalesService } from './locales.service';

/** Limits the locales folder to canvas-only mode. */
@Service()
export class CanvasOnlyLocalesService {
	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly localesService: LocalesService,
	) {}

	async init(): Promise<void> {
		const { localesDir, defaultLocale } = this.globalConfig.localization;

		if (!this.globalConfig.canvasOnly.enabled) {
			if (localesDir !== '') {
				this.logger.warn(
					'Ignored N8N_LOCALES_DIR, because it has an effect only when N8N_CANVAS_ONLY is true.',
				);
			}
			await this.localesService.removeCopies();
			return;
		}

		if (localesDir === '') {
			await this.localesService.removeCopies();
			return;
		}

		await this.localesService.loadFromDir(localesDir);

		if (!this.localesService.isAvailable(defaultLocale)) {
			const codes = this.localesService.getAvailableLocales().map(({ code }) => code);
			this.logger.warn(
				`The default locale "${defaultLocale}" is not available. The editor shows English. Available locales: ${codes.join(', ')}.`,
			);
		}
	}
}
