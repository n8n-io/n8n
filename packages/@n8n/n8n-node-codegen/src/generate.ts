import type { INodeProperties } from 'n8n-workflow';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { buildProperties, renderNodeFiles } from './build-properties';
import { overridesModuleSchema } from './overrides';
import { loadModule } from './parse';
import { formatReport } from './report';
import { resolveOperations } from './resolve-operations';
import { parseYaml } from './spec/parse-yaml';
import { readSpec } from './spec/read-spec';
import type { GenerateConfig, Spec } from './types';

interface GenerateResult {
	report: string;
	errors: string[];
	properties: INodeProperties[];
	files: Map<string, string>;
}

async function loadSpec(config: GenerateConfig): Promise<Spec> {
	const [routes, envelope] = await Promise.all([
		readFile(config.routesFile, 'utf8'),
		readFile(config.envelopeFile, 'utf8'),
	]);
	return readSpec({ routes: parseYaml(routes), envelope: parseYaml(envelope) }, config.spec);
}

export async function generate(config: GenerateConfig): Promise<GenerateResult> {
	const [spec, { overrides, defaultResource }] = await Promise.all([
		loadSpec(config),
		loadModule({
			file: config.overridesFile,
			schema: overridesModuleSchema,
			subject: 'the overrides',
		}),
	]);
	const { rows, errors } = resolveOperations(spec, overrides, config.spec, defaultResource);
	const resourceIds = [...new Set(rows.map((row) => row.resource.id))].sort();
	const inNode = rows
		.filter((row) => row.excludeReason === undefined)
		.sort((a, b) => resourceIds.indexOf(a.resource.id) - resourceIds.indexOf(b.resource.id));
	const properties = buildProperties(inNode, config.spec, defaultResource);
	return {
		report: formatReport(rows),
		errors,
		properties,
		files: renderNodeFiles(properties, resourceIds, path.basename(config.outputFile), inNode),
	};
}
