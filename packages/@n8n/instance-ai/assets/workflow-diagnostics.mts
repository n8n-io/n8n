import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Diagnostic } from 'typescript/unstable/async';

// Declares the SDK functions that build.mjs sets as globals.
// A sandbox from before this file existed does not have it.
const SDK_GLOBALS_FILENAME = 'sdk-globals.d.ts';

function formatMessage(diagnostic: Diagnostic, indent = ''): string {
	return [
		indent + diagnostic.text,
		...(diagnostic.messageChain ?? []).map((child) => formatMessage(child, indent + '  ')),
	].join('\n');
}

// Check only the requested source and its imports. Do not execute the source.
async function main(): Promise<void> {
	// The sandbox installs this dependency from its own package manifest.
	// eslint-disable-next-line import-x/no-extraneous-dependencies
	const { API, DiagnosticCategory } = await import('typescript/unstable/async');
	const cwd = process.cwd();
	const configPath = path.join(cwd, `.workflow-diagnostics-${process.pid}.json`);
	const sdkGlobalsPath = path.join(cwd, SDK_GLOBALS_FILENAME);
	const config = JSON.stringify({
		extends: './tsconfig.json',
		// `include` is empty, so the SDK globals must be in `files`.
		files: [...(existsSync(sdkGlobalsPath) ? [sdkGlobalsPath] : []), path.resolve(process.argv[2])],
		include: [],
	});
	const api = new API({
		cwd,
		fs: {
			fileExists: (file) => (file === configPath ? true : undefined),
			readFile: (file) => (file === configPath ? config : undefined),
		},
	});
	try {
		const snapshot = await api.updateSnapshot({ openProjects: [configPath] });
		const project = snapshot.getProject(configPath);
		if (!project) throw new Error('Cannot open the workflow project');
		const program = project.program;
		const diagnostics = [
			...(await program.getSyntacticDiagnostics()),
			...(await program.getBindDiagnostics()),
			...(await program.getSemanticDiagnostics()),
			...(await program.getProgramDiagnostics()),
			...(await program.getGlobalDiagnostics()),
		];
		const errors: string[] = [];
		for (const diagnostic of diagnostics) {
			if (diagnostic.category !== DiagnosticCategory.Error) continue;
			const message = `error TS${diagnostic.code}: ${formatMessage(diagnostic)}`;
			if (!diagnostic.fileName) {
				errors.push(message);
				continue;
			}
			const file = path.relative(cwd, diagnostic.fileName);
			if (file.startsWith('..' + path.sep) || file.split(path.sep).includes('node_modules'))
				continue;
			const source = await program.getSourceFile(diagnostic.fileName);
			if (!source || source.isDeclarationFile) continue;
			let location = file;
			if (diagnostic.pos >= 0) {
				const position = source.getLineAndCharacterOfPosition(diagnostic.pos);
				location = `${file}(${position.line + 1},${position.character + 1})`;
			}
			errors.push(`${location}: ${message}`);
		}
		console.log(JSON.stringify([...new Set(errors)]));
	} finally {
		await api.close();
	}
}

await main();
