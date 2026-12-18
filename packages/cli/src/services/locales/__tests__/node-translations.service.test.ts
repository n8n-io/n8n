import type { Logger } from '@n8n/backend-common';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INodeTypeDescription } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { NodeTranslationsService } from '../node-translations.service';

/** A description as a node class holds it: `name` has no package prefix. */
const node = (name: string, displayName: string) =>
	mock<INodeTypeDescription>({ displayName, name, description: '', properties: [] });

const GMAIL = 'n8n-nodes-base.gmail';

describe('NodeTranslationsService', () => {
	let localesDir: string;
	let logger: ReturnType<typeof mock<Logger>>;
	let service: NodeTranslationsService;

	const writeLocaleFile = (relativePath: string, content: string) => {
		const file = path.join(localesDir, relativePath);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	};

	beforeEach(() => {
		localesDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'n8n-node-translations-test-')));
		logger = mock<Logger>();
		service = new NodeTranslationsService(logger);
		service.addLocale('es', path.join(localesDir, 'es'), localesDir);
	});

	afterEach(() => {
		rmSync(localesDir, { recursive: true, force: true });
	});

	describe('translateNode', () => {
		it('translates a description with the file of its node type', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			writeLocaleFile(
				'es/nodes/@n8n/n8n-nodes-langchain.agent.json',
				'{"header":{"displayName":"Agente de IA"}}',
			);

			const gmail = await service.translateNode('es', GMAIL, node('gmail', 'Gmail'));
			const agent = await service.translateNode(
				'es',
				'@n8n/n8n-nodes-langchain.agent',
				node('agent', 'AI Agent'),
			);

			expect(gmail.displayName).toBe('Correo');
			// The name of the description does not change
			expect(gmail.name).toBe('gmail');
			expect(agent.displayName).toBe('Agente de IA');
		});

		it('keeps the English text for a node type without a file', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			const slack = node('slack', 'Slack');

			expect(await service.translateNode('es', 'n8n-nodes-base.slack', slack)).toBe(slack);
		});

		it('keeps the English text for a file that is not valid JSON, with no warning', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{ not json');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('es', GMAIL, gmail)).toBe(gmail);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('uses only a file in the nodes folder of the language', async () => {
			writeLocaleFile('de/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Post"}}');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('es', `../../de/nodes/${GMAIL}`, gmail)).toBe(gmail);
		});

		it('keeps the English text for a language that the locales folder does not supply', async () => {
			writeLocaleFile('es/nodes/n8n-nodes-base.gmail.json', '{"header":{"displayName":"Correo"}}');
			const gmail = node('gmail', 'Gmail');

			expect(await service.translateNode('fr', GMAIL, gmail)).toBe(gmail);
			service.clear();
			expect(await service.translateNode('es', GMAIL, gmail)).toBe(gmail);
		});
	});
});
