import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDefaultRunner } from '../index.js';
import { PrometheusCollectorOwnershipRule } from './prometheus-collector-ownership.rule.js';

describe('Prometheus collector ownership', () => {
	const core = 'packages/cli/src/metrics/prometheus';
	const agents = 'packages/cli/src/modules/agents';
	const usage = 'packages/modules/model-usage/backend/src';
	const collector = 'export class Sample implements PrometheusMetricsCollector {}';
	const analyze = () => new PrometheusCollectorOwnershipRule().analyze({ rootDir });
	let rootDir: string;

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prometheus-ownership-'));
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	function write(file: string, content: string) {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		return fullPath;
	}

	function hook(source: string, returned = 'Sample') {
		return `export class FeatureModule {
			async prometheusMetrics() {
				const { Sample } = await import('${source}');
				return [${returned}];
			}
		}`;
	}

	it('rejects the agent queue collector in the built-in list by default', async () => {
		const file = write(
			`${core}/built-in-collectors.ts`,
			"import { AgentQueueMetricsCollector } from '@/modules/agents/agent-queue-metrics.collector';\n" +
				'export const BUILT_IN_COLLECTORS = [AgentQueueMetricsCollector];',
		);
		const runner = createDefaultRunner();
		const rule = 'prometheus-collector-ownership';
		const report = await runner.runRule(rule, { rootDir }, rootDir);

		expect(runner.getEnabledRules()).toContain(rule);
		expect(report?.results[0].violations).toContainEqual(
			expect.objectContaining({
				file,
				line: 1,
				severity: 'error',
				message: expect.stringContaining('prometheusMetrics()'),
			}),
		);
	});

	it.each([
		"import Queue = require('@/modules/agents/agent-queue-metrics.collector');",
		'const Queue = require(`@/modules/agents/agent-queue-metrics.collector`);',
	])('rejects a runtime dependency in the built-in list: %s', (dependency) => {
		const file = write(`${core}/built-in-collectors.ts`, dependency);
		expect(analyze()).toEqual([expect.objectContaining({ file, line: 1 })]);
	});

	it('rejects central imports through a barrel outside core', () => {
		write(
			'packages/cli/src/services/index.ts',
			"export { Sample } from '@/modules/agents/metrics.service';",
		);
		const file = write(
			`${core}/built-in-collectors.ts`,
			"import { Sample } from '@/services'; export const BUILT_IN_COLLECTORS = [Sample];",
		);
		expect(analyze()).toEqual([expect.objectContaining({ file, line: 1 })]);
	});

	it.each([
		[`${core}/queue/turns.collector.ts`, "const queue = import('../../../modules/agents/queue');"],
		[`${core}/usage.collector.ts`, "export * from '@n8n/backend-module-model-usage';"],
		[
			`${agents}/metrics.service.ts`,
			"import { Config } from '@n8n/backend-module-model-usage/config';",
		],
		[`${usage}/metrics.service.ts`, "import { Queue } from '@/modules/agents/queue';"],
	])('rejects a dependency on another module in %s', (location, dependency) => {
		const file = write(location, `${dependency}\n${collector}`);
		expect(analyze()).toContainEqual(
			expect.objectContaining({
				file,
				line: 1,
				message: expect.stringContaining('prometheusMetrics()'),
			}),
		);
	});

	it.each([
		['packages/cli/src/services', 'Sample', 'outside'],
		[core, 'TokenExchangeMetricsCollector', 'token-exchange'],
		[usage, 'PrometheusMcpPostSaveMetricsService', 'mcp'],
	])('rejects a misplaced collector in %s even without internal imports', (dir, name, reason) => {
		const file = write(
			`${dir}/metrics.service.ts`,
			`export class ${name} implements PrometheusMetricsCollector {}`,
		);
		expect(analyze()).toContainEqual(
			expect.objectContaining({ file, message: expect.stringContaining(reason) }),
		);
	});

	it.each([
		['missing hook', 'export class FeatureModule {}'],
		['unused import', hook('./metrics.service.js', '')],
		['different file', hook('./other.service.js')],
	])('requires the owner to return the collector: %s', (_, entry) => {
		const file = write(`${agents}/metrics.service.ts`, collector);
		write(`${agents}/agents.module.ts`, entry);
		expect(analyze()).toContainEqual(
			expect.objectContaining({ file, message: expect.stringContaining('prometheusMetrics()') }),
		);
	});

	it.each([
		[
			'eager',
			`import { Sample } from '@/modules/agents/metrics.service';
			export class UsageModule { async prometheusMetrics() { return [Sample]; } }`,
		],
		[
			'arrow field',
			`import { Sample } from '@/modules/agents/metrics.service';
			export class UsageModule { prometheusMetrics = async () => [Sample]; }`,
		],
		[
			'function field with a foreign import',
			`export class UsageModule {
				prometheusMetrics = async function () {
					const { Sample } = await import('@/modules/agents/metrics.service');
					return [Sample];
				};
			}`,
		],
		[
			'field with a helper',
			`import { Sample } from '@/modules/agents/metrics.service';
			const load = async () => [Sample];
			export class UsageModule { prometheusMetrics = load; }`,
		],
		[
			'conditional',
			`export class UsageModule {
			async prometheusMetrics() {
				const { Sample } = await import('@/modules/agents/metrics.service');
				if (enabled) return [Sample];
				return [];
			}
		}`,
		],
	])('rejects registration by a second module: %s', (_, entry) => {
		write(`${agents}/metrics.service.ts`, collector);
		write(`${agents}/agents.module.ts`, hook('./metrics.service.js'));
		const file = write(`${usage}/model-usage.module.ts`, entry);
		expect(analyze()).toEqual([
			expect.objectContaining({ file, message: expect.stringContaining('prometheusMetrics()') }),
		]);
	});

	it.each([agents, usage])('accepts a collector registered by its owner in %s', (owner) => {
		write(`${owner}/nested/metrics.service.ts`, `import { Queue } from '../queue';\n${collector}`);
		write(`${owner}/feature.module.ts`, hook('./nested/metrics.service.js'));
		expect(analyze()).toEqual([]);
	});

	it('accepts a field that imports and returns its own collector', () => {
		write(`${agents}/metrics.service.ts`, collector);
		write(
			`${agents}/agents.module.ts`,
			`export class AgentsModule {
				prometheusMetrics = async () => {
					const { Sample } = await import('./metrics.service.js');
					return [Sample];
				};
			}`,
		);
		expect(analyze()).toEqual([]);
	});

	it('accepts core collectors that use shared services and module status', () => {
		write(
			`${core}/workflow-engine-metrics.collector.ts`,
			`
			import { ModuleRegistry } from '@n8n/backend-common';
			import type { Engine } from '@/modules/engine-v2';
			import type Queue = require('@/modules/agents/queue');
			export class WorkflowEngineMetricsCollector implements PrometheusMetricsCollector {
				get enabled() { return this.moduleRegistry.isActive('engine-v2'); }
			}`,
		);
		write(
			`${core}/sso-login-metrics.collector.ts`,
			`
			import { EventService } from '@n8n/backend-services';
			export class SsoLoginMetricsCollector implements PrometheusMetricsCollector {}`,
		);
		write(
			`${core}/built-in-collectors.ts`,
			`
			import { SsoLoginMetricsCollector } from './sso-login-metrics.collector';
			import { WorkflowEngineMetricsCollector } from './workflow-engine-metrics.collector';
			export const BUILT_IN_COLLECTORS = [SsoLoginMetricsCollector, WorkflowEngineMetricsCollector];`,
		);
		expect(analyze()).toEqual([]);
	});
});
