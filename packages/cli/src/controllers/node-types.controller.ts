import { GetNodeTypesByIdentifierRequestDto } from '@n8n/api-types';
import { Body, Post, RestController } from '@n8n/decorators';
import { Request } from 'express';
import get from 'lodash/get';
import type { INodeTypeDescription, INodeTypeNameVersion } from 'n8n-workflow';
import { coerce } from 'semver';

import { NodeTypes } from '@/node-types';
import { LocalesService } from '@/services/locales/locales.service';
import { NodeTranslationsService } from '@/services/locales/node-translations.service';

/**
 * Parse a node type identifier string (name@version) into name and version
 * @param identifier - e.g., "n8n-nodes-base.httpRequest@4.2"
 * @returns { name, version } or null if invalid
 */
function parseNodeTypeIdentifier(identifier: string): { name: string; version: number } | null {
	const atIndex = identifier.lastIndexOf('@');
	if (atIndex === -1) return null;

	const name = identifier.substring(0, atIndex);
	if (!name) return null;

	const versionStr = identifier.substring(atIndex + 1);
	if (!coerce(versionStr)) return null;

	return { name, version: parseFloat(versionStr) };
}

@RestController('/node-types')
export class NodeTypesController {
	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly localesService: LocalesService,
		private readonly nodeTranslationsService: NodeTranslationsService,
	) {}

	@Post('/')
	async getNodeInfo(req: Request) {
		const nodeInfos = get(req, 'body.nodeInfos', []) as INodeTypeNameVersion[];

		return await Promise.all(
			nodeInfos.map(async ({ name, version }) => await this.getDescription(name, version)),
		);
	}

	/**
	 * Get node types by their identifier strings (name@version format)
	 * This endpoint is optimized for fetching specific node types when doing incremental syncs
	 */
	@Post('/by-identifier')
	async getNodeTypesByIdentifier(
		@Body payload: GetNodeTypesByIdentifierRequestDto,
	): Promise<INodeTypeDescription[]> {
		const { identifiers = [] } = payload;
		const nodeTypes: INodeTypeDescription[] = [];

		for (const identifier of identifiers) {
			const parsed = parseNodeTypeIdentifier(identifier);
			if (!parsed) continue;

			try {
				nodeTypes.push(await this.getDescription(parsed.name, parsed.version));
			} catch {
				// Skip node types that don't exist (may have been removed)
			}
		}

		return nodeTypes;
	}

	/** Returns the description in the language that the editor shows. */
	private async getDescription(name: string, version: number): Promise<INodeTypeDescription> {
		const locale = this.localesService.getDefaultLocale();

		// A language of the locales folder gets its text from the files of the operator and of
		// the node packages. Each other language uses the old translation files of the nodes.
		const translator = this.nodeTranslationsService.createTranslator(locale);
		if (!translator) {
			return await this.nodeTypes.getDescriptionWithTranslation(name, version, locale);
		}

		const description = await this.nodeTypes.getDescriptionWithTranslation(name, version, 'en');
		// A tool variant of a node stays English.
		return this.nodeTypes.resolveBaseName(name).isSyntheticTool
			? description
			: translator.translateNode(description);
	}
}
