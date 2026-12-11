import assert from 'node:assert/strict';
import ts from 'typescript';

/** Check the published declaration graph, including declarations from dependencies. */
export function checkDeclarations(entrypoints: string[]) {
	const program = ts.createProgram(entrypoints, {
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
		noEmit: true,
	});

	for (const entrypoint of entrypoints) {
		assert(program.getSourceFile(entrypoint), `Missing declaration entrypoint: ${entrypoint}`);
	}

	for (const source of program.getSourceFiles()) {
		const { importedFiles, referencedFiles, typeReferenceDirectives } = ts.preProcessFile(
			source.text,
		);
		for (const reference of [...importedFiles, ...referencedFiles, ...typeReferenceDirectives]) {
			assert(
				reference.fileName !== 'element-plus' && !reference.fileName.startsWith('element-plus/'),
				`${source.fileName} references ${reference.fileName}. Export Element Plus components from the legacy entrypoint.`,
			);
		}
	}
}
