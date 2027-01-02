import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { Node, Project, SyntaxKind, ts } from 'ts-morph';
import type {
	ArrowFunction,
	ClassInstanceMemberTypes,
	FunctionExpression,
	MethodDeclaration,
} from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	CLI_PATH,
	findCliFiles,
	importReferences,
	isWithin,
	loadCliCompilerOptions,
	resolveLocalImport,
} from '../utils/cli-imports.js';

const GUIDANCE =
	'Keep the collector in its owning module and register it through prometheusMetrics().';

// Imports alone cannot identify a feature that uses only shared services, such as EventService.
const FEATURE_OWNERS = new Map([
	['Agent', 'agents'],
	['AgentQueue', 'agents'],
	['LiveAgent', 'agents'],
	['InstanceAi', 'instance-ai'],
	['McpPostSave', 'mcp'],
	['TokenExchange', 'token-exchange'],
	['CodeSandbox', 'code-sandbox'],
	['ExecutionLedger', 'execution-ledger'],
	['ExecutionLimits', 'execution-limits'],
	['Lease', 'durable-leases'],
	['ModelUsage', 'model-usage'],
]);

function moduleOf(rootDir: string, filePath: string) {
	const relative = path.relative(rootDir, filePath).split(path.sep).join('/');
	return (
		/^packages\/cli\/src\/modules\/([^/]+)/.exec(relative)?.[1] ??
		/^packages\/modules\/([^/]+)\/backend(?:\/|$)/.exec(relative)?.[1]
	);
}

type MetricsHook = MethodDeclaration | ArrowFunction | FunctionExpression;

// Match const { Collector } = await import('./file.js'); return [Collector];
function hookImports(hook: MetricsHook) {
	const imports = new Map<string, { name: string; specifier: string }>();
	for (const declaration of hook.getVariableDeclarations()) {
		const bindings = declaration.getNameNode();
		const call = declaration.getInitializerIfKind(SyntaxKind.AwaitExpression)?.getExpression();
		if (!Node.isObjectBindingPattern(bindings) || !Node.isCallExpression(call)) continue;
		if (call.getExpression().getKind() !== SyntaxKind.ImportKeyword) continue;
		const [source] = call.getArguments();
		if (!Node.isStringLiteral(source)) continue;
		for (const binding of bindings.getElements()) {
			imports.set(binding.getName(), {
				name: binding.getPropertyNameNode()?.getText() ?? binding.getName(),
				specifier: source.getLiteralText(),
			});
		}
	}
	return imports;
}

function hookReturns(hook: MetricsHook) {
	const body = hook.getBody();
	if (body && !Node.isBlock(body)) return [body];
	return hook
		.getDescendantsOfKind(SyntaxKind.ReturnStatement)
		.filter(
			(statement) =>
				statement.getFirstAncestor((node) => ts.isFunctionLike(node.compilerNode)) === hook,
		);
}

function checkHook(
	member: ClassInstanceMemberTypes,
	resolve: (specifier: string) => string | undefined,
	report: (line: number, reason: string) => void,
	registered: Set<string>,
) {
	const hook = Node.isPropertyDeclaration(member) ? member.getInitializer() : member;
	if (
		!Node.isMethodDeclaration(hook) &&
		!Node.isArrowFunction(hook) &&
		!Node.isFunctionExpression(hook)
	) {
		report(member.getStartLineNumber(), 'Define the hook as a method or an inline function.');
		return;
	}

	const imports = hookImports(hook);
	for (const statement of hookReturns(hook)) {
		const array = Node.isReturnStatement(statement) ? statement.getExpression() : statement;
		if (!Node.isArrayLiteralExpression(array)) {
			report(statement.getStartLineNumber(), 'Return an array of collector classes.');
			continue;
		}
		for (const item of array.getElements()) {
			const binding = imports.get(item.getText());
			const target = binding && resolve(binding.specifier);
			if (!target || !binding) {
				report(
					item.getStartLineNumber(),
					`Use a dynamic import from this module for ${item.getText()}${binding ? `, not "${binding.specifier}"` : ''}.`,
				);
				continue;
			}
			registered.add(`${target.replace(/\.[jt]s$/, '')}.ts#${binding.name}`);
		}
	}
}

export class PrometheusCollectorOwnershipRule extends BaseRule<CodeHealthContext> {
	readonly id = 'prometheus-collector-ownership';
	readonly name = 'Prometheus Collector Ownership';
	readonly description = 'Only the owning backend module can register a feature collector.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const cli = path.join(rootDir, CLI_PATH, 'src');
		const core = path.join(cli, 'metrics/prometheus');
		const options = loadCliCompilerOptions(rootDir);
		const project = new Project({ useInMemoryFileSystem: true });
		const violations: Violation[] = [];
		const registered = new Set<string>();
		const collectors = [];
		const files = findCliFiles([
			`${cli}/**/*.ts`,
			`${rootDir}/packages/modules/*/backend/src/**/*.ts`,
			'!**/__tests__/**',
			'!**/*.{test,spec,d}.ts',
		]);
		for (const filePath of files) {
			const builtIn = isWithin(core, filePath);
			const content = fs.readFileSync(filePath, 'utf8');
			const entry = filePath.endsWith('.module.ts') && content.includes('prometheusMetrics');
			if (!builtIn && !entry && !content.includes('MetricsCollector')) continue;

			const file = project.createSourceFile(filePath, content);
			const owner = moduleOf(rootDir, filePath);
			const resolve = (specifier: string) =>
				resolveLocalImport(rootDir, filePath, specifier, options);
			const report = (line: number, reason: string) => {
				violations.push(this.createViolation(filePath, line, 1, `${reason} ${GUIDANCE}`));
			};

			const resolveOwned = (specifier: string) => {
				const target = resolve(specifier);
				return target && moduleOf(rootDir, target) === owner ? target : undefined;
			};
			let hasCollector = false;
			for (const cls of file.getClasses()) {
				const hook = entry && owner && cls.getInstanceMember('prometheusMetrics');
				if (hook) checkHook(hook, resolveOwned, report, registered);

				const name = cls.getName();
				if (!name) continue;
				const implementsCollector = cls
					.getImplements()
					.some((type) => type.getText() === 'PrometheusMetricsCollector');
				if (!implementsCollector && !name.endsWith('MetricsCollector')) continue;
				hasCollector = true;
				const feature = name.replace(/^Prometheus/, '').replace(/Metrics(Service|Collector)$/, '');
				const expected = FEATURE_OWNERS.get(feature);
				const line = cls.getStartLineNumber();
				if (expected && expected !== owner) {
					report(line, `${name} belongs to the ${expected} module.`);
				} else if (owner) {
					collectors.push({ filePath, line, name, owner });
				} else if (!builtIn) {
					report(line, `${name} is outside the CLI Prometheus directory and backend modules.`);
				}
			}

			if (!builtIn && !hasCollector) continue;
			const list = filePath === path.join(core, 'built-in-collectors.ts');
			for (const { specifier, line, typeOnly } of importReferences(file)) {
				if (typeOnly) continue;
				const target = resolve(specifier);
				const dependency = target
					? moduleOf(rootDir, target)
					: /^@n8n\/backend-module-([^/]+)/.exec(specifier)?.[1];
				if (list && (!target || !isWithin(core, target))) {
					report(line, `The built-in list can only import core collectors, not "${specifier}".`);
				} else if (dependency && dependency !== owner) {
					report(line, `Collectors here must not load "${specifier}".`);
				}
			}
		}
		for (const { filePath, line, name, owner } of collectors) {
			if (registered.has(`${filePath}#${name}`)) continue;
			const message = `${owner} must import ${name} dynamically and return it from prometheusMetrics().`;
			violations.push(this.createViolation(filePath, line, 1, message));
		}
		return violations;
	}
}
