import { GetNodeTypesByIdentifierRequestDto } from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Body, Post, RestController } from '@n8n/decorators';
import { Response } from 'express';
import get from 'lodash/get';
import type { INodeTypeDescription, INodeTypeNameVersion } from 'n8n-workflow';

import { NodeTypes } from '@/node-types';
import { LocalesService } from '@/services/locales/locales.service';
import { NodeTranslationsService } from '@/services/locales/node-translations.service';
import { parseNodeTypeIdentifier } from '@/utils';

@RestController('/node-types')
export class NodeTypesController {
	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly localesService: LocalesService,
		private readonly nodeTranslationsService: NodeTranslationsService,
	) {}

	@Post('/')
	async getNodeInfo(req: AuthenticatedRequest) {
		const nodeInfos = get(req, 'body.nodeInfos', []) as INodeTypeNameVersion[];
		const locale = this.localesService.resolveLocale(req.user.settings?.locale);

		return await Promise.all(
			nodeInfos.map(async ({ name, version }) => await this.getDescription(name, version, locale)),
		);
	}

	/**
	 * Get node types by their identifier strings (name@version format)
	 * This endpoint is optimized for fetching specific node types when doing incremental syncs
	 */
	@Post('/by-identifier')
	async getNodeTypesByIdentifier(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: GetNodeTypesByIdentifierRequestDto,
	): Promise<INodeTypeDescription[]> {
		const { identifiers = [] } = payload;
		const locale = this.localesService.resolveLocale(req.user.settings?.locale);
		const nodeTypes: INodeTypeDescription[] = [];

		for (const identifier of identifiers) {
			const parsed = parseNodeTypeIdentifier(identifier);
			if (!parsed) continue;

			try {
				nodeTypes.push(await this.getDescription(parsed.name, parsed.version, locale));
			} catch {
				// Skip node types that don't exist (may have been removed)
			}
		}

		return nodeTypes;
	}

	/** Returns the description in the language that the editor shows to the user. */
	private async getDescription(
		name: string,
		version: number,
		locale: string,
	): Promise<INodeTypeDescription> {
		// A language of the locales folder gets its text from the files of the operator. Each
		// other language uses the translation files of the node package.
		if (!this.nodeTranslationsService.hasLocale(locale)) {
			return await this.nodeTypes.getDescriptionWithTranslation(name, version, locale);
		}

		const description = await this.nodeTypes.getDescriptionWithTranslation(name, version, 'en');
		// A tool variant of a node stays English.
		return this.nodeTypes.resolveBaseName(name).isSyntheticTool
			? description
			: await this.nodeTranslationsService.translateNode(locale, name, description);
	}
}
