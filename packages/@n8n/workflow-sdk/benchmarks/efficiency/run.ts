/**
 * Deterministic efficiency benchmark for workflow builds.
 *
 *   pnpm bench:efficiency capture --arm legacy   # the baseline commit, from frozen measurements
 *   pnpm bench:efficiency capture --arm compact  # the current tree
 *   pnpm bench:efficiency compare legacy compact
 *   pnpm bench:efficiency freeze                 # in a checkout of the baseline commit
 *
 * See README.md for the metric and its limits.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { ARMS, type Arm } from './lib/arms';
import {
	CORPUS_FILE,
	loadCorpus,
	nodeRequestFor,
	requestKey,
	selectCorpus,
	type NodeRequest,
} from './lib/corpus';
import { NODE_DEFINITION_DIRS, RESULTS_DIR } from './lib/paths';
import { instanceAiSession, mcpSession, simulate, type SessionCost } from './lib/session';
import { loadSurfaces, type Surfaces } from './lib/surfaces';
import { countTokens } from './lib/tokens';
import { generateWorkflowCode } from '../../src/codegen/index';
import { buildImports } from '../../src/codegen/emit-instance-ai';
import { parseWorkflowCode } from '../../src/codegen/parse-workflow-code';
import type { WorkflowJSON } from '../../src/types/base';
import { setSchemaBaseDirs } from '../../src/validation/node-parameter-schema/schema-validator';

const BASELINE_FILE = path.resolve(__dirname, 'baseline-artifacts.json');

interface WorkflowResult {
	id: string;
	nodes: number;
	codeTokens: number;
	nodeTypeTokens: number;
	searchTokens: number;
	mcp: SessionCost;
	instanceAi: SessionCost;
}

interface RunResult {
	arm: string;
	texts: Record<string, number>;
	workflows: WorkflowResult[];
}

const CHAT_MODEL_PREFIX = '@n8n/n8n-nodes-langchain.lmChat';

function uniqueRequests(workflow: WorkflowJSON): NodeRequest[] {
	const seen = new Map<string, NodeRequest>();
	for (const node of workflow.nodes) {
		const request = nodeRequestFor(node);
		seen.set(requestKey(request), request);
	}
	return [...seen.values()];
}

/** One search query for each node type, as an agent would phrase it. */
function searchQueries(workflow: WorkflowJSON): string[] {
	const names = workflow.nodes.map((node) =>
		node.type
			.slice(node.type.lastIndexOf('.') + 1)
			.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
			.toLowerCase(),
	);
	return [...new Set(names)];
}

/** The best-practices technique that the instructions point to for this workflow. */
function techniqueFor(workflow: WorkflowJSON): string {
	const types = workflow.nodes.map((node) => node.type);
	const has = (fragment: string) => types.some((type) => type.includes(fragment));
	if (has('chatTrigger')) return 'chatbot';
	if (has('formTrigger')) return 'form_input';
	if (has('scheduleTrigger')) return 'scheduling';
	if (has('langchain.')) return 'content_generation';
	return 'data_transformation';
}

function generateCode(workflow: WorkflowJSON, arm: Arm, importLine: boolean): string {
	const body = generateWorkflowCode({
		workflow,
		includePositions: false,
		...arm.codegenOptions,
	});
	return importLine ? `${buildImports(body)}\n\n${body}` : body;
}

function nodeConfigsJson(workflow: WorkflowJSON): string {
	return JSON.stringify({
		nodes: workflow.nodes.map((node) => ({
			name: node.name,
			type: node.type,
			typeVersion: node.typeVersion,
			parameters: node.parameters ?? {},
		})),
	});
}

function measureTexts(surfaces: Surfaces): Record<string, number> {
	return {
		'mcp.instructions': countTokens(surfaces.mcp.instructions),
		'mcp.reference': countTokens(surfaces.mcp.reference),
		'mcp.bestPracticesList': countTokens(surfaces.mcp.bestPracticesList),
		'instanceAi.skill': countTokens(surfaces.instanceAi.skill),
		'instanceAi.postBuildFlow': countTokens(surfaces.instanceAi.postBuildFlow),
		'instanceAi.modelSelection': countTokens(surfaces.instanceAi.modelSelection),
	};
}

interface Artifacts {
	texts: Record<string, number>;
	bestPractices: (technique: string) => number;
	nodeTypes: (id: string, workflow: WorkflowJSON) => number;
	search: (id: string, workflow: WorkflowJSON) => number;
}

interface BaselineArtifacts {
	texts: Record<string, number>;
	bestPractices: Record<string, number>;
	workflows: Record<string, { nodeTypes: number; search: number }>;
}

/** Token counts that were measured on the baseline commit. */
function baselineArtifacts(): Artifacts {
	const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as BaselineArtifacts;
	return {
		texts: baseline.texts,
		bestPractices: (technique) => baseline.bestPractices[technique] ?? 0,
		nodeTypes: (id) => baseline.workflows[id].nodeTypes,
		search: (id) => baseline.workflows[id].search,
	};
}

/** Token counts of the current tree. */
function treeArtifacts(surfaces: Surfaces): Artifacts {
	return {
		texts: measureTexts(surfaces),
		bestPractices: (technique) => countTokens(surfaces.mcp.bestPractices(technique)),
		nodeTypes: (_id, workflow) => countTokens(surfaces.getNodeTypes(uniqueRequests(workflow))),
		search: (_id, workflow) => countTokens(surfaces.searchNodes(searchQueries(workflow))),
	};
}

function capture(arm: Arm, artifacts: Artifacts): RunResult {
	const { texts } = artifacts;
	const workflows: WorkflowResult[] = [];

	for (const { id, workflow } of loadCorpus()) {
		const code = generateCode(workflow, arm, arm.importLine.mcp);
		const instanceAiCode = generateCode(workflow, arm, arm.importLine.instanceAi);
		// A syntax that does not parse back would make the numbers meaningless.
		const parsed = parseWorkflowCode(code.replace(/^import .*$/m, ''));
		if (parsed.nodes.length !== workflow.nodes.length) {
			throw new Error(
				`Workflow ${id}: the ${arm.name} code has ${parsed.nodes.length} nodes, expected ${workflow.nodes.length}`,
			);
		}

		const inputs = {
			code: countTokens(code),
			nodeConfigs: countTokens(nodeConfigsJson(workflow)),
			searchResult: artifacts.search(id, workflow),
			nodeTypes: artifacts.nodeTypes(id, workflow),
		};

		const mcp = mcpSession(
			{
				instructions: texts['mcp.instructions'],
				reference: texts['mcp.reference'],
				bestPractices: artifacts.bestPractices(techniqueFor(workflow)),
			},
			arm.mcp,
			inputs,
		);
		const instanceAi = instanceAiSession(
			{
				skill: texts['instanceAi.skill'],
				postBuildFlow: texts['instanceAi.postBuildFlow'],
				modelSelection: texts['instanceAi.modelSelection'],
			},
			{ ...inputs, code: countTokens(instanceAiCode) },
			workflow.nodes.some((node) => node.type.startsWith(CHAT_MODEL_PREFIX)),
		);

		workflows.push({
			id,
			nodes: workflow.nodes.length,
			codeTokens: inputs.code,
			nodeTypeTokens: inputs.nodeTypes,
			searchTokens: inputs.searchResult,
			mcp: simulate(mcp.baseContext, mcp.steps),
			instanceAi: simulate(instanceAi.baseContext, instanceAi.steps),
		});
	}

	return { arm: arm.name, texts, workflows };
}

const TECHNIQUES = [
	'chatbot',
	'form_input',
	'scheduling',
	'content_generation',
	'data_transformation',
];

/** Measure the current tree and write the file that the `legacy` arm reads. */
function freeze(surfaces: Surfaces, commit: string): void {
	const artifacts = treeArtifacts(surfaces);
	const workflows: BaselineArtifacts['workflows'] = {};
	for (const { id, workflow } of loadCorpus()) {
		workflows[id] = {
			nodeTypes: artifacts.nodeTypes(id, workflow),
			search: artifacts.search(id, workflow),
		};
	}
	const baseline = {
		commit,
		texts: artifacts.texts,
		bestPractices: Object.fromEntries(
			TECHNIQUES.map((technique) => [technique, artifacts.bestPractices(technique)]),
		),
		workflows,
	};
	fs.writeFileSync(BASELINE_FILE, JSON.stringify(baseline, null, '\t') + '\n');
	console.log(`Wrote ${path.relative(process.cwd(), BASELINE_FILE)} for commit ${commit}`);
}

function ensureCorpus(surfaces: Surfaces): void {
	if (fs.existsSync(CORPUS_FILE)) return;
	const ids = selectCorpus((workflow) => {
		if (!uniqueRequests(workflow).every((request) => surfaces.hasDefinition(request))) return false;
		try {
			const code = generateWorkflowCode({ workflow, includePositions: false });
			return parseWorkflowCode(code).nodes.length === workflow.nodes.length;
		} catch {
			return false;
		}
	});
	fs.writeFileSync(CORPUS_FILE, JSON.stringify(ids, null, '\t') + '\n');
	console.log(`Selected ${ids.length} workflows for the corpus`);
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]) => sum(values) / values.length;

function summarize(result: RunResult) {
	const pick = (select: (workflow: WorkflowResult) => number) =>
		Math.round(mean(result.workflows.map(select)));
	return {
		'code tokens per workflow': pick((w) => w.codeTokens),
		'node type tokens per workflow': pick((w) => w.nodeTypeTokens),
		'search tokens per workflow': pick((w) => w.searchTokens),
		'MCP: model calls': pick((w) => w.mcp.calls),
		'MCP: input tokens processed': pick((w) => w.mcp.inputProcessed),
		'MCP: output tokens': pick((w) => w.mcp.output),
		'MCP: cost, no cache': pick((w) => w.mcp.costUncached),
		'MCP: cost, with cache': pick((w) => w.mcp.costCached),
		'Instance AI: model calls': pick((w) => w.instanceAi.calls),
		'Instance AI: input tokens processed': pick((w) => w.instanceAi.inputProcessed),
		'Instance AI: output tokens': pick((w) => w.instanceAi.output),
		'Instance AI: cost, no cache': pick((w) => w.instanceAi.costUncached),
		'Instance AI: cost, with cache': pick((w) => w.instanceAi.costCached),
	};
}

function readResult(name: string): RunResult {
	return JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, `${name}.json`), 'utf8')) as RunResult;
}

function change(before: number, after: number): string {
	if (before === 0) return 'n/a';
	const percent = ((after - before) / before) * 100;
	return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`;
}

function compare(beforeName: string, afterName: string): void {
	const before = readResult(beforeName);
	const after = readResult(afterName);
	const rows: string[] = [
		`| Metric | ${beforeName} | ${afterName} | Change |`,
		'|---|---:|---:|---:|',
	];

	const add = (label: string, a: number, b: number) =>
		rows.push(`| ${label} | ${a} | ${b} | ${change(a, b)} |`);

	for (const key of Object.keys(before.texts)) {
		add(`text: ${key}`, before.texts[key], after.texts[key] ?? 0);
	}
	const beforeSummary = summarize(before);
	const afterSummary = summarize(after);
	for (const key of Object.keys(beforeSummary) as Array<keyof typeof beforeSummary>) {
		add(key, beforeSummary[key], afterSummary[key]);
	}
	console.log(`Workflows: ${before.workflows.length}. All values are means for one workflow.\n`);
	console.log(rows.join('\n'));
}

async function main(): Promise<void> {
	const [command, ...rest] = process.argv.slice(2);

	if (command === 'capture') {
		const armName = rest[rest.indexOf('--arm') + 1];
		const arm = ARMS[armName];
		if (!arm) throw new Error(`Unknown arm. Use one of: ${Object.keys(ARMS).join(', ')}`);
		// A node without a version takes the latest version from these definitions.
		setSchemaBaseDirs(NODE_DEFINITION_DIRS);
		let artifacts: Artifacts;
		if (arm.artifacts === 'baseline') {
			artifacts = baselineArtifacts();
		} else {
			const surfaces = await loadSurfaces();
			ensureCorpus(surfaces);
			artifacts = treeArtifacts(surfaces);
		}
		const result = capture(arm, artifacts);
		fs.mkdirSync(RESULTS_DIR, { recursive: true });
		const file = path.join(RESULTS_DIR, `${arm.name}.json`);
		fs.writeFileSync(file, JSON.stringify(result, null, '\t') + '\n');
		console.log(`Wrote ${path.relative(process.cwd(), file)}`);
		console.table(summarize(result));
		return;
	}

	if (command === 'freeze') {
		const commit = rest[rest.indexOf('--commit') + 1];
		if (!commit || rest.indexOf('--commit') === -1) {
			throw new Error('Usage: run.ts freeze --commit <sha of this checkout>');
		}
		setSchemaBaseDirs(NODE_DEFINITION_DIRS);
		freeze(await loadSurfaces(), commit);
		return;
	}

	if (command === 'compare' && rest.length === 2) {
		compare(rest[0], rest[1]);
		return;
	}

	console.error(
		'Usage: run.ts capture --arm <name> | compare <before> <after> | freeze --commit <sha>',
	);
	process.exit(1);
}

void main();
