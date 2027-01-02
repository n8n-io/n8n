import { RuleRunner } from '@n8n/rules-engine';
import type { RuleSettingsMap } from '@n8n/rules-engine';

import type { CodeHealthContext } from './context.js';
import { AgentsInstanceAiBoundaryRule } from './rules/agents-instance-ai-boundary.rule.js';
import { AdrConventionsRule } from './rules/adr-conventions.rule.js';
import { CatalogViolationsRule } from './rules/catalog-violations.rule.js';
import { DockerConventionsRule } from './rules/docker-conventions.rule.js';
import { EditorFeatureFoldersRule } from './rules/editor-feature-folders.rule.js';
import { EncryptionBoundaryRule } from './rules/encryption-boundary.rule.js';
import { EndpointScopeCoverageRule } from './rules/endpoint-scope-coverage.rule.js';
import { ExperimentalIsolationRule } from './rules/experimental-isolation.rule.js';
import { KnowledgeModuleBoundaryRule } from './rules/knowledge-module-boundary.rule.js';
import { LintConfigLayeringRule } from './rules/lint-config-layering.rule.js';
import { MigrationBackportRule } from './rules/migration-backport.rule.js';
import { MigrationBusyTableRule } from './rules/migration-busy-table.rule.js';
import { MigrationConventionsRule } from './rules/migration-conventions.rule.js';
import { MigrationTimestampRule } from './rules/migration-timestamp.rule.js';
import { ModuleOwnershipRule } from './rules/module-ownership.rule.js';
import { RepositoryCompositionRule } from './rules/repository-composition.rule.js';
import { SingleInstanceLibsRule } from './rules/single-instance-libs.rule.js';
import { SingleInstanceLockfileRule } from './rules/single-instance-lockfile.rule.js';
import { SkillsModuleBoundaryRule } from './rules/skills-module-boundary.rule.js';
import { StaleOverridesRule } from './rules/stale-overrides.rule.js';
import { SubpathPurityRule } from './rules/subpath-purity.rule.js';
import { TypeormPersistenceBoundaryRule } from './rules/typeorm-persistence-boundary.rule.js';
import { WorkflowPermissionsRule } from './rules/workflow-permissions.rule.js';
import { WorkflowPrTargetSafetyRule } from './rules/workflow-pr-target-safety.rule.js';

export type { CodeHealthContext } from './context.js';
export { AgentsInstanceAiBoundaryRule } from './rules/agents-instance-ai-boundary.rule.js';
export { AdrConventionsRule } from './rules/adr-conventions.rule.js';
export { CatalogViolationsRule } from './rules/catalog-violations.rule.js';
export { DockerConventionsRule } from './rules/docker-conventions.rule.js';
export { EditorFeatureFoldersRule } from './rules/editor-feature-folders.rule.js';
export { EncryptionBoundaryRule } from './rules/encryption-boundary.rule.js';
export { EndpointScopeCoverageRule } from './rules/endpoint-scope-coverage.rule.js';
export { ExperimentalIsolationRule } from './rules/experimental-isolation.rule.js';
export { KnowledgeModuleBoundaryRule } from './rules/knowledge-module-boundary.rule.js';
export { LintConfigLayeringRule } from './rules/lint-config-layering.rule.js';
export { MigrationBackportRule } from './rules/migration-backport.rule.js';
export { MigrationBusyTableRule } from './rules/migration-busy-table.rule.js';
export { MigrationConventionsRule } from './rules/migration-conventions.rule.js';
export { MigrationTimestampRule } from './rules/migration-timestamp.rule.js';
export { ModuleOwnershipRule } from './rules/module-ownership.rule.js';
export { RepositoryCompositionRule } from './rules/repository-composition.rule.js';
export { SingleInstanceLibsRule } from './rules/single-instance-libs.rule.js';
export { SingleInstanceLockfileRule } from './rules/single-instance-lockfile.rule.js';
export { SkillsModuleBoundaryRule } from './rules/skills-module-boundary.rule.js';
export { StaleOverridesRule } from './rules/stale-overrides.rule.js';
export { SubpathPurityRule } from './rules/subpath-purity.rule.js';
export type { SubpathSpec } from './rules/subpath-purity.rule.js';
export { TypeormPersistenceBoundaryRule } from './rules/typeorm-persistence-boundary.rule.js';
export { WorkflowPermissionsRule } from './rules/workflow-permissions.rule.js';
export { WorkflowPrTargetSafetyRule } from './rules/workflow-pr-target-safety.rule.js';

const defaultRuleSettings: RuleSettingsMap = {
	'agents-instance-ai-boundary': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'skills-module-boundary': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'knowledge-module-boundary': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'repository-composition': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'docker-conventions': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'workflow-permissions': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'adr-conventions': {
		enabled: true,
		severity: 'error',
		options: {
			// Catalysts stays for the ADRs written before it split into Core Application and Core Execution.
			allowedOwners: [
				'API & OEM',
				'Assistant',
				'Catalysts',
				'Core Application',
				'Core Execution',
				'Governance & Observability',
				'Identity & Access',
				'Nodes',
			],
		},
	},
	'catalog-violations': {
		enabled: true,
		severity: 'error',
		options: { workspaceFile: 'pnpm-workspace.yaml' },
	},
	'workflow-pr-target-safety': {
		enabled: true,
		severity: 'error',
		// ci-owners-required-reviews.yml only calls DevHub and checks out no code.
		options: { allowedWorkflows: ['ci-cla-check.yml', 'ci-owners-required-reviews.yml'] },
	},
	'migration-timestamp': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'migration-conventions': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'migration-backport': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'migration-busy-table': {
		// The CLI fails on any violation, warnings too. Keep this off until warnings do not block.
		enabled: false,
		severity: 'warning',
		options: {},
	},
	'single-instance-libs': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'single-instance-lockfile': {
		enabled: true,
		severity: 'error',
		options: { lockFile: 'pnpm-lock.yaml' },
	},
	'encryption-boundary': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'typeorm-persistence-boundary': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'lint-config-layering': {
		enabled: true,
		severity: 'error',
		// This package is a dependency of @n8n/eslint-config, so extending it
		// would be a cycle.
		options: { exempt: ['packages/frontend/@n8n/eslint-plugin-design-system'] },
	},
	'stale-overrides': {
		enabled: true,
		severity: 'warning',
		options: { workspaceFile: 'pnpm-workspace.yaml', lockFile: 'pnpm-lock.yaml' },
	},
	'endpoint-scope-coverage': {
		// Disabled by default: enabling gates CI on ~129 existing authenticated-unscoped
		// routes, which must first be reviewed and grandfathered into the baseline.
		enabled: false,
		severity: 'warning',
		options: { packages: ['packages/cli'] },
	},
	'module-ownership': {
		enabled: true,
		severity: 'error',
		// These modules have no team yet. Do not add an entry: give the new module an owner.
		options: { knownGaps: ['custom-fields', 'execution-ledger'] },
	},
	'experimental-isolation': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'editor-feature-folders': {
		enabled: true,
		severity: 'error',
		options: {},
	},
	'subpath-purity': {
		enabled: true,
		severity: 'error',
		options: {
			subpaths: [
				{
					name: '@n8n/backend-network/transport',
					entry: 'packages/@n8n/backend-network/src/transport.ts',
					forbidden: ['@n8n/di', '@n8n/backend-common', '@n8n/config', 'cache-manager', 'axios'],
					allowedExternals: ['n8n-workflow', 'undici'],
				},
				{
					name: '@n8n/backend-network/proxy',
					entry: 'packages/@n8n/backend-network/src/proxy/index.ts',
					forbidden: [
						'@n8n/di',
						'@n8n/backend-common',
						'@n8n/config',
						'cache-manager',
						'axios',
						'undici',
					],
					allowedExternals: [
						'http',
						'https',
						'http-proxy-agent',
						'https-proxy-agent',
						'proxy-from-env',
					],
				},
				{
					// SSRF/DNS are the *guard* layers, not the transport layer. They may
					// depend on DI/config/backend-common, but must never pull an HTTP
					// client — that would mean the guard started doing the fetching.
					name: '@n8n/backend-network/ssrf',
					entry: 'packages/@n8n/backend-network/src/ssrf/index.ts',
					forbidden: ['axios', 'undici'],
				},
				{
					name: '@n8n/backend-network/dns',
					entry: 'packages/@n8n/backend-network/src/dns/index.ts',
					forbidden: ['axios', 'undici'],
				},
			],
		},
	},
};

function mergeSettings(defaults: RuleSettingsMap, overrides?: RuleSettingsMap): RuleSettingsMap {
	if (!overrides) return defaults;

	const merged = { ...defaults };
	for (const [ruleId, override] of Object.entries(overrides)) {
		const base = merged[ruleId];
		merged[ruleId] = base
			? { ...base, ...override, options: { ...base.options, ...override?.options } }
			: override;
	}
	return merged;
}

export function createDefaultRunner(settings?: RuleSettingsMap): RuleRunner<CodeHealthContext> {
	const runner = new RuleRunner<CodeHealthContext>();
	runner.registerRule(new AgentsInstanceAiBoundaryRule());
	runner.registerRule(new SkillsModuleBoundaryRule());
	runner.registerRule(new KnowledgeModuleBoundaryRule());
	runner.registerRule(new RepositoryCompositionRule());
	runner.registerRule(new DockerConventionsRule());
	runner.registerRule(new WorkflowPermissionsRule());
	runner.registerRule(new AdrConventionsRule());
	runner.registerRule(new CatalogViolationsRule());
	runner.registerRule(new WorkflowPrTargetSafetyRule());
	runner.registerRule(new MigrationTimestampRule());
	runner.registerRule(new MigrationConventionsRule());
	runner.registerRule(new MigrationBackportRule());
	runner.registerRule(new MigrationBusyTableRule());
	runner.registerRule(new SingleInstanceLibsRule());
	runner.registerRule(new SingleInstanceLockfileRule());
	runner.registerRule(new EditorFeatureFoldersRule());
	runner.registerRule(new EncryptionBoundaryRule());
	runner.registerRule(new TypeormPersistenceBoundaryRule());
	runner.registerRule(new LintConfigLayeringRule());
	runner.registerRule(new StaleOverridesRule());
	runner.registerRule(new EndpointScopeCoverageRule());
	runner.registerRule(new SubpathPurityRule());
	runner.registerRule(new ExperimentalIsolationRule());
	runner.registerRule(new ModuleOwnershipRule());
	runner.applySettings(mergeSettings(defaultRuleSettings, settings));
	return runner;
}
