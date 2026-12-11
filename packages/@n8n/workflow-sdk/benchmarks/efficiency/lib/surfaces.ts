/**
 * Collects the text that each surface gives to the model, from the current tree.
 * Text that other packages own is loaded by path, so that this package does not
 * depend on them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { NodeRequest } from './corpus';
import {
	AI_UTILITIES_NODE_CATALOG,
	INSTANCE_AI_DIR,
	MCP_BUILDER_DIR,
	NODES_JSON,
	NODE_DEFINITION_DIRS,
} from './paths';
import {
	bestPracticesRegistry,
	TechniqueDescription,
	type WorkflowTechniqueType,
} from '../../../src/prompts/best-practices';
import { GROUPING_GUIDANCE } from '../../../src/prompts/sdk-reference';

async function importByPath<T>(file: string): Promise<T> {
	return (await import(pathToFileURL(file).href)) as T;
}

interface NodeCatalogModule {
	NodeTypeParser: new (nodeTypes: unknown[]) => unknown;
	searchCodeBuilderNodes: (parser: unknown, queries: string[]) => { results: string };
	getNodeTypes: (requests: NodeRequest[], options: { nodeDefinitionDirs: string[] }) => string;
	getNodeTypeDefinition: (
		nodeId: string,
		version: string | undefined,
		dirs: string[],
		discriminators?: { resource?: string; operation?: string; mode?: string },
	) => { content: string; error?: string };
}

export interface Surfaces {
	mcp: {
		instructions: string;
		reference: string;
		bestPracticesList: string;
		bestPractices: (technique: string) => string;
	};
	instanceAi: {
		skill: string;
		postBuildFlow: string;
		modelSelection: string;
	};
	searchNodes: (queries: string[]) => string;
	getNodeTypes: (requests: NodeRequest[]) => string;
	hasDefinition: (request: NodeRequest) => boolean;
}

function readInstanceAiSkill(relativePath: string): string {
	const text = fs.readFileSync(
		path.join(INSTANCE_AI_DIR, 'skills/workflow-builder', relativePath),
		'utf8',
	);
	// The skill loader strips the front matter and fills this placeholder.
	return text
		.replace(/^---\n[\s\S]*?\n---\n/, '')
		.replaceAll('{{GROUPING_GUIDANCE_PLACEHOLDER}}', GROUPING_GUIDANCE);
}

function bestPracticesList(): string {
	const techniques = Object.entries(TechniqueDescription).map(([key, description]) => {
		const documented = bestPracticesRegistry[key as WorkflowTechniqueType] !== undefined;
		return `- ${key}${documented ? '' : ' (no detailed documentation yet)'} — ${description}`;
	});
	return [...techniques, '', GROUPING_GUIDANCE].join('\n');
}

export async function loadSurfaces(): Promise<Surfaces> {
	for (const dir of NODE_DEFINITION_DIRS) {
		if (!fs.existsSync(dir)) {
			throw new Error(`Node definitions not found at ${dir}. Build the node packages first.`);
		}
	}

	const catalog = await importByPath<NodeCatalogModule>(AI_UTILITIES_NODE_CATALOG);
	const nodeTypes = NODES_JSON.flatMap(
		(file) => JSON.parse(fs.readFileSync(file, 'utf8')) as unknown[],
	);
	const parser = new catalog.NodeTypeParser(nodeTypes);

	const { getMcpInstructions } = await importByPath<{
		getMcpInstructions: (options: { isBuilderEnabled: boolean }) => string;
	}>(path.join(MCP_BUILDER_DIR, 'mcp-instructions.ts'));
	const { getSdkReferenceContent } = await importByPath<{
		getSdkReferenceContent: () => string;
	}>(path.join(MCP_BUILDER_DIR, 'sdk-reference-content.ts'));

	return {
		mcp: {
			instructions: getMcpInstructions({ isBuilderEnabled: true }),
			reference: getSdkReferenceContent(),
			bestPracticesList: bestPracticesList(),
			bestPractices: (technique) =>
				bestPracticesRegistry[technique as WorkflowTechniqueType]?.getDocumentation() ?? '',
		},
		instanceAi: {
			skill: readInstanceAiSkill('SKILL.md'),
			postBuildFlow: readInstanceAiSkill('references/post-build-flow.md'),
			modelSelection: readInstanceAiSkill('references/model-selection.md'),
		},
		searchNodes: (queries) => catalog.searchCodeBuilderNodes(parser, queries).results,
		getNodeTypes: (requests) =>
			catalog.getNodeTypes(requests, { nodeDefinitionDirs: NODE_DEFINITION_DIRS }),
		hasDefinition: (request) =>
			!catalog.getNodeTypeDefinition(request.nodeId, request.version, NODE_DEFINITION_DIRS, {
				resource: request.resource,
				operation: request.operation,
				mode: request.mode,
			}).error,
	};
}
