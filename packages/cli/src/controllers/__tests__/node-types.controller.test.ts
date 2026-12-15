import type { AuthenticatedRequest } from '@n8n/db';
import type { Response } from 'express';
import type { INodeTypeDescription } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import type { LocalesService } from '@/services/locales/locales.service';
import { DescriptionTranslator, toNodeTranslationFile } from '@/services/locales/node-translations';
import type { NodeTranslationsService } from '@/services/locales/node-translations.service';

import { NodeTypesController } from '../node-types.controller';

const description = (name: string, displayName: string) =>
	mock<INodeTypeDescription>({ name, displayName, description: '', properties: [] });

describe('NodeTypesController', () => {
	const nodeTypes = mock<NodeTypes>();
	const localesService = mock<LocalesService>();
	const nodeTranslationsService = mock<NodeTranslationsService>();
	const controller = new NodeTypesController(nodeTypes, localesService, nodeTranslationsService);

	const spanishFiles = {
		nodes: new Map([
			['n8n-nodes-base.gmail', toNodeTranslationFile({ header: { displayName: 'Correo' } })],
			['n8n-nodes-base.gmailTool', toNodeTranslationFile({ header: { displayName: 'Útil' } })],
		]),
		credentials: new Map(),
	};

	const requestOf = (userLocale?: string) =>
		mock<AuthenticatedRequest>({ user: { settings: { locale: userLocale } } });

	beforeEach(() => {
		vi.resetAllMocks();
		localesService.resolveLocale.mockImplementation(
			(userLocale) => userLocale ?? localesService.getDefaultLocale(),
		);
		nodeTypes.getDescriptionWithTranslation.mockImplementation(async (name, _version, locale) =>
			description(name, `${name} in ${locale}`),
		);
		nodeTypes.resolveBaseName.mockImplementation((name) => ({
			baseName: name,
			isSyntheticTool: name.endsWith('Tool'),
		}));
	});

	it('translates a description with the files of a language of the locales folder', async () => {
		localesService.getDefaultLocale.mockReturnValue('es');
		nodeTranslationsService.createTranslator.mockImplementation((code) =>
			code === 'es' ? new DescriptionTranslator(spanishFiles) : undefined,
		);

		const descriptions = await controller.getNodeTypesByIdentifier(requestOf(), mock<Response>(), {
			identifiers: [
				'n8n-nodes-base.gmail@1',
				'n8n-nodes-base.gmailTool@1',
				'n8n-nodes-base.slack@1',
			],
		});

		expect(descriptions.map(({ displayName }) => displayName)).toEqual([
			'Correo',
			// A tool variant and a node without a file stay English
			'n8n-nodes-base.gmailTool in en',
			'n8n-nodes-base.slack in en',
		]);
	});

	it('uses the translations of the node package for each other language', async () => {
		localesService.getDefaultLocale.mockReturnValue('de');
		nodeTranslationsService.createTranslator.mockReturnValue(undefined);

		const descriptions = await controller.getNodeTypesByIdentifier(requestOf(), mock<Response>(), {
			identifiers: ['n8n-nodes-base.gmail@1'],
		});

		expect(descriptions.map(({ displayName }) => displayName)).toEqual([
			'n8n-nodes-base.gmail in de',
		]);
	});

	it('translates into the language of the user', async () => {
		localesService.getDefaultLocale.mockReturnValue('de');
		nodeTranslationsService.createTranslator.mockImplementation((code) =>
			code === 'es' ? new DescriptionTranslator(spanishFiles) : undefined,
		);

		const descriptions = await controller.getNodeInfo(
			mock<AuthenticatedRequest>({
				user: { settings: { locale: 'es' } },
				body: { nodeInfos: [{ name: 'n8n-nodes-base.gmail', version: 1 }] },
			}),
		);

		expect(localesService.resolveLocale).toHaveBeenCalledWith('es');
		expect(descriptions.map(({ displayName }) => displayName)).toEqual(['Correo']);
	});
});
