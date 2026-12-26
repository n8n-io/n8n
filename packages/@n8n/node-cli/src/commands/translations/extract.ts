import { cancel, intro, log, outro, spinner } from '@clack/prompts';
import { Command } from '@oclif/core';

import type { ExtractResult } from '../../translations/extract-translations';
import { ENGLISH, toDisplayPath, TRANSLATIONS_DIR } from '../../translations/translation-files';
import { ensureN8nPackage, getCommandHeader } from '../../utils/prompts';
import { runTscBuild } from '../build';

export default class TranslationsExtract extends Command {
	static override description =
		'Write the English translation file of each node and credential type of the package';
	static override examples = ['<%= config.bin %> <%= command.id %>'];
	static override flags = {};

	async run(): Promise<void> {
		await this.parse(TranslationsExtract);

		const commandName = 'n8n-node translations extract';
		intro(await getCommandHeader(commandName));

		await ensureN8nPackage(commandName);

		const buildSpinner = spinner();
		buildSpinner.start('Building TypeScript files');
		try {
			await runTscBuild();
			buildSpinner.stop('TypeScript build successful');
		} catch {
			cancel('TypeScript build failed');
			this.exit(1);
		}

		let result: ExtractResult;
		try {
			// Each command loads at startup. A static import makes each command load n8n-workflow.
			const { extractTranslations } = await import('../../translations/extract-translations.js');
			result = await extractTranslations(process.cwd());
		} catch (error) {
			cancel(error instanceof Error ? error.message : String(error));
			this.exit(1);
		}

		printResult(result);

		outro('✓ Translation files written');
	}
}

function printResult(result: ExtractResult) {
	if (result.conflicts.length > 0) {
		log.warning(
			[
				`Keys with texts that the files cannot keep apart: ${result.conflicts.length}. These keys have no entry, so each text stays in English. To translate them, add the key to the file by hand.`,
				...result.conflicts.map(
					({ file, key, englishTexts }) =>
						`  ${file}: ${key}: ${englishTexts.map((text) => JSON.stringify(text)).join(' | ')}`,
				),
			].join('\n'),
		);
	}

	for (const { file, keys } of result.missingKeys) {
		log.warning(`${file} does not have these keys: ${keys.join(', ')}`);
	}
	for (const file of result.missingFiles) {
		log.warning(`${file} does not exist. The type shows English text in this language.`);
	}
	for (const file of result.unmatchedFiles) {
		log.warning(`${file} matches no node and no credential type of the package.`);
	}
	for (const { file, reason } of result.unreadableFiles) {
		log.warning(`${file} could not be read: ${reason}`);
	}
	for (const { node, credential } of result.externalCredentials) {
		log.warning(
			`The node "${node}" uses the credential type "${credential}" of another package. If n8n adds the option "Custom API Call" for it, the English file does not have its keys. Add them by hand: "resource.options.__CUSTOM_API_CALL__.displayName" and "operation.options.__CUSTOM_API_CALL__.displayName".`,
		);
	}

	log.success(
		`Node files: ${result.nodeFileCount}. Credential files: ${result.credentialFileCount}. Keys: ${result.keyCount}. Folder: ${toDisplayPath(TRANSLATIONS_DIR, ENGLISH)}.`,
	);
}
