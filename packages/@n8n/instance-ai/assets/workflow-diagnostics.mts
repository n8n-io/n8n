import path from 'node:path';

// Check only the requested source and its imports. Do not execute the source.
async function main(): Promise<void> {
	// The sandbox installs this dependency from its own package manifest.
	// eslint-disable-next-line import-x/no-extraneous-dependencies
	const { API, DiagnosticCategory, flattenDiagnosticMessage } = await import('typescript/async');
	const cwd = process.cwd();
	const configPath = path.join(cwd, `.workflow-diagnostics-${process.pid}.json`);
	const config = JSON.stringify({
		extends: './tsconfig.json',
		files: [path.resolve(process.argv[2])],
		include: [],
	});
	const api = new API({ cwd });
	try {
		const snapshot = await api.createSnapshot({
			openProjects: [configPath],
			fileSystem: { kind: 'layer', files: { [configPath]: config } },
		});
		const project = snapshot.getConfiguredProject(configPath);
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
			if (diagnostic.category !== Number(DiagnosticCategory.Error)) continue;
			const message = `error TS${diagnostic.code}: ${flattenDiagnosticMessage(diagnostic, '\n')}`;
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
