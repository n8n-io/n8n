import { cancel, intro, log, outro, spinner } from '@clack/prompts';
import { Command } from '@oclif/core';
import glob from 'fast-glob';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { rimraf } from 'rimraf';

import { checkTranslationFiles, copyTranslationFiles } from '../translations/translation-files';
import { runCommand } from '../utils/child-process';
import { ensureN8nPackage, getCommandHeader } from '../utils/prompts';

export default class Build extends Command {
	static override description = 'Compile the node in the current directory and copy assets';
	static override examples = ['<%= config.bin %> <%= command.id %>'];
	static override flags = {};

	async run(): Promise<void> {
		await this.parse(Build);

		const commandName = 'n8n-node build';
		intro(await getCommandHeader(commandName));

		await ensureN8nPackage(commandName);

		try {
			await checkTranslationFiles(process.cwd());
		} catch (error) {
			cancel(error instanceof Error ? error.message : String(error));
			this.exit(1);
		}

		const buildSpinner = spinner();
		buildSpinner.start('Building TypeScript files');
		await rimraf('dist');

		try {
			await runTscBuild();
			buildSpinner.stop('TypeScript build successful');
		} catch (error) {
			cancel('TypeScript build failed');
			this.exit(1);
		}

		const copyStaticFilesSpinner = spinner();
		copyStaticFilesSpinner.start('Copying static files');
		await copyStaticFiles();
		copyStaticFilesSpinner.stop('Copied static files');

		outro('✓ Build successful');
	}
}

export async function runTscBuild(): Promise<void> {
	return await runCommand('tsc', [], {
		context: 'local',
		printOutput: ({ stdout, stderr }) => {
			log.error(stdout.concat(stderr).toString());
		},
	});
}

/** Shared with the dev watcher, so copied and watched paths cannot drift. */
export const STATIC_ASSET_IGNORE = ['dist', 'node_modules'];

export async function copyStaticFiles() {
	const staticFiles = glob.sync(['**/*.{png,svg}', '**/__schema__/**/*.json'], {
		ignore: STATIC_ASSET_IGNORE,
	});

	await Promise.all(
		staticFiles.map(async (filePath) => {
			const destPath = path.join('dist', filePath);
			await mkdir(path.dirname(destPath), { recursive: true });
			return await cp(filePath, destPath, { recursive: true });
		}),
	);

	await copyTranslationFiles(process.cwd());
}
