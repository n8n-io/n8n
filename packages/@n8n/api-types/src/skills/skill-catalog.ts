export const CATALOG_REVIEWED_AT = '2026-12-03';
export const CATALOG_CATEGORIES = [
	'build',
	'improve',
	'agents',
	'data',
	'writing',
	'design',
] as const;
export type SkillCatalogCategory = (typeof CATALOG_CATEGORIES)[number];

interface CatalogEntry<Slug extends string, TextKey extends string> {
	slug: Slug;
	id?: string;
	repository: string;
	category: SkillCatalogCategory;
	publisher: string;
	isOfficial?: boolean;
	requirementsKey: TextKey;
	license: string;
	reviewedRevision: string;
	referenceFiles: readonly string[];
	installs?: number;
}

const N8N_SKILL_DEFAULTS = {
	repository: 'n8n-io/skills',
	publisher: 'n8n',
	isOfficial: true,
	requirementsKey: 'settings.context.skills.catalog.requirements.n8n',
	license: 'Apache-2.0',
	reviewedRevision: '626f50fdf2934116eea2c5469339e03d2d524e83',
} as const;

const MARKETING_SKILL_DEFAULTS = {
	repository: 'coreyhaines31/marketingskills',
	publisher: 'coreyhaines31',
	category: 'writing',
	requirementsKey: 'settings.context.skills.catalog.requirements.text',
	license: 'MIT',
	reviewedRevision: '1f837447b20bb6f0e72d87b80ece1c221c362c7d',
} as const;

function defineCatalog<Slug extends string, TextKey extends string>(
	entries: ReadonlyArray<CatalogEntry<Slug, TextKey>>,
) {
	return entries.map(({ slug, id = slug, ...entry }) => {
		const location = `skills/${slug}`;
		const key = `settings.context.skills.catalog.entries.${slug}` as const;
		const branch = 'main';
		return {
			...entry,
			id,
			location,
			branch,
			url: `https://github.com/${entry.repository}/tree/${branch}/${location}`,
			name: slug,
			descriptionKey: `${key}.description` as const,
			excerptKey: `${key}.excerpt` as const,
		};
	});
}

/** A reviewed selection. Browsing this list makes no network requests. */
export const SKILL_CATALOG = defineCatalog([
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-workflow-lifecycle-official',
		category: 'build',
		referenceFiles: [
			'references/FOLDER_LIMITATIONS.md',
			'references/MCP_ACCESS_PER_WORKFLOW.md',
			'references/NAMING_CONVENTIONS.md',
			'references/NODE_GROUPS.md',
			'references/REVIEW_CHECKLIST.md',
			'references/STICKY_NOTES.md',
			'references/TESTING.md',
			'references/VALIDATION_CHECKLIST.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-subworkflows-official',
		category: 'build',
		referenceFiles: ['references/NAMING_AND_DISCOVERY.md', 'references/SUBWORKFLOW_PATTERNS.md'],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-expressions-official',
		category: 'build',
		referenceFiles: [],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-node-configuration-official',
		category: 'build',
		referenceFiles: [
			'references/AI_NODES.md',
			'references/COMMS_NODES.md',
			'references/DATABASE_NODES.md',
			'references/HTTP_NODES.md',
			'references/MERGE_NODE.md',
			'references/SWITCH_FALLBACK.md',
			'references/TRIGGER_NODES.md',
			'references/WEBHOOK_NODES.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-code-nodes-official',
		category: 'build',
		referenceFiles: [
			'references/ARROW_FUNCTIONS_IN_EDIT_FIELDS.md',
			'references/DECISION_TREE.md',
			'references/JAVASCRIPT_PATTERNS.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-loops-official',
		category: 'build',
		referenceFiles: ['references/HTTP_PAGINATION.md', 'references/LOOP_OVER_ITEMS.md'],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-agents-official',
		category: 'agents',
		referenceFiles: [
			'references/APPROVALS.md',
			'references/CHANNELS.md',
			'references/CONFIG.md',
			'references/KNOWLEDGE.md',
			'references/MCP_BUILD.md',
			'references/MEMORY.md',
			'references/MESSAGE_AN_AGENT.md',
			'references/SESSIONS_AND_DEBUGGING.md',
			'references/SKILLS.md',
			'references/SUB_AGENTS.md',
			'references/TASKS.md',
			'references/TOOLS.md',
		],
	},

	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-debugging-official',
		category: 'improve',
		referenceFiles: ['references/FETCHING_N8N_SOURCE.md', 'references/PARAMETER_VERIFICATION.md'],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-error-handling-official',
		category: 'improve',
		referenceFiles: [
			'references/API_WORKFLOWS.md',
			'references/ERROR_WORKFLOWS.md',
			'references/NODE_ERROR_OUTPUTS.md',
			'references/RESPONSE_SHAPES.md',
			'references/examples/validation-subworkflow-usage.ts',
			'references/examples/validation-subworkflow.ts',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-credentials-and-security-official',
		category: 'build',
		referenceFiles: [
			'references/CREDENTIAL_SYSTEM.md',
			'references/CUSTOM_CREDENTIALS.md',
			'references/FINDING_API_DOCS.md',
			'references/HTTP_REQUEST_WITH_AUTH.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-binary-and-data-official',
		category: 'data',
		referenceFiles: [
			'references/AGENT_TOOL_BINARY.md',
			'references/BINARY_BASICS.md',
			'references/CDN_REQUIREMENT.md',
			'references/MERGE_FOR_CONTEXT.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-data-tables-official',
		category: 'data',
		referenceFiles: [
			'references/DEDUP_PATTERNS.md',
			'references/OPERATIONS.md',
			'references/SCHEMA_DESIGN.md',
		],
	},
	{
		...N8N_SKILL_DEFAULTS,
		slug: 'n8n-extending-mcp-official',
		category: 'agents',
		referenceFiles: [],
	},
	{
		id: 'anthropics/skills/frontend-design',
		slug: 'frontend-design',
		category: 'design',
		publisher: 'anthropics',
		repository: 'anthropics/skills',
		referenceFiles: ['LICENSE.txt'],
		requirementsKey: 'settings.context.skills.catalog.requirements.design',
		license: 'Apache-2.0',
		installs: 1130034,
		reviewedRevision: 'e4bb5d960d87126ff3b3a8af1a104b7db67560ba',
	},
	{
		id: 'juliusbrussee/caveman/caveman',
		slug: 'caveman',
		category: 'writing',
		publisher: 'juliusbrussee',
		repository: 'juliusbrussee/caveman',
		referenceFiles: ['README.md'],
		requirementsKey: 'settings.context.skills.catalog.requirements.text',
		license: 'Apache-2.0',
		installs: 631596,
		reviewedRevision: '9b243662ff98d392bc0a95b865a554583d71be75',
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/copywriting',
		slug: 'copywriting',
		referenceFiles: [
			'evals/evals.json',
			'references/ai-tells.md',
			'references/copy-frameworks.md',
			'references/natural-transitions.md',
		],
		installs: 258118,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/seo-audit',
		slug: 'seo-audit',
		referenceFiles: [
			'evals/evals.json',
			'references/ai-writing-detection.md',
			'references/international-seo.md',
			'references/local-seo-pages-and-measurement.md',
			'references/local-seo-profile-and-citations.md',
			'references/local-seo.md',
			'references/rankings-push.md',
			'references/title-tags.md',
		],
		requirementsKey: 'settings.context.skills.catalog.requirements.web',
		installs: 257461,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/marketing-psychology',
		slug: 'marketing-psychology',
		referenceFiles: ['evals/evals.json'],
		installs: 179908,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/content-strategy',
		slug: 'content-strategy',
		referenceFiles: [
			'evals/evals.json',
			'references/content-distribution.md',
			'references/headless-cms.md',
		],
		installs: 179830,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/ai-seo',
		slug: 'ai-seo',
		referenceFiles: [
			'evals/evals.json',
			'references/agent-defaults.md',
			'references/agent-readiness.md',
			'references/ai-attribution.md',
			'references/answer-accuracy.md',
			'references/citations-vs-recommendations.md',
			'references/content-patterns.md',
			'references/content-types.md',
			'references/format-volatility.md',
			'references/linkedin-ai-citations.md',
			'references/multilingual-and-commerce.md',
			'references/okf.md',
			'references/platform-ranking-factors.md',
			'references/positioning-and-consensus.md',
			'references/prompt-portfolio.md',
			'references/youtube-ai-citations.md',
		],
		requirementsKey: 'settings.context.skills.catalog.requirements.web',
		installs: 167146,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/copy-editing',
		slug: 'copy-editing',
		referenceFiles: [
			'evals/evals.json',
			'references/checklist.md',
			'references/content-refresh.md',
			'references/plain-english-alternatives.md',
		],
		installs: 164102,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/programmatic-seo',
		slug: 'programmatic-seo',
		referenceFiles: [
			'evals/evals.json',
			'references/implementation-platforms.md',
			'references/playbooks.md',
		],
		installs: 163422,
	},
	{
		...MARKETING_SKILL_DEFAULTS,
		id: 'coreyhaines31/marketingskills/marketing-ideas',
		slug: 'marketing-ideas',
		referenceFiles: [
			'evals/evals.json',
			'references/guerrilla-marketing.md',
			'references/ideas-by-category.md',
		],
		installs: 159635,
	},
]);

export type SkillCatalogEntry = (typeof SKILL_CATALOG)[number];
