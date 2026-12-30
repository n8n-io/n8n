export const RUNTIME_SKILL_REGISTRY_SCHEMA_VERSION = 1 as const;

export const RUNTIME_SKILL_FILE_NAME = 'SKILL.md';

/** Maximum UTF-8 bytes of instruction or linked-file content before truncation. */
export const RUNTIME_SKILL_MAX_OUTPUT_BYTES = 72 * 1024;

export const SKILL_LOAD_TOOL_NAME = 'load_skill';

export const RUNTIME_SKILL_LINKED_FILE_GROUPS = [
	'references',
	'templates',
	'scripts',
	'assets',
	'examples',
] as const;

export interface RuntimeSkillLinkedFile {
	path: string;
	/** Content metadata can be absent until a deferred file is read. */
	bytes?: number;
	sha256?: string;
}

export type RuntimeSkillLinkedFileGroup =
	| (typeof RUNTIME_SKILL_LINKED_FILE_GROUPS)[number]
	| 'other';

export interface RuntimeSkillLinkedFiles {
	references: RuntimeSkillLinkedFile[];
	templates: RuntimeSkillLinkedFile[];
	scripts: RuntimeSkillLinkedFile[];
	assets: RuntimeSkillLinkedFile[];
	examples: RuntimeSkillLinkedFile[];
	other: RuntimeSkillLinkedFile[];
}

export interface RuntimeSkillIndexEntry {
	name: string;
	description: string;
	/** Tool groups in the tool catalog whose tools this skill uses, such as `workflows` or `credentials`. */
	recommendedToolGroups?: string[];
}

export interface RuntimeSkillInterfaceContract {
	displayName?: string;
	shortDescription?: string;
	defaultPrompt?: string;
	icon?: string;
	brandColor?: string;
}

export interface RuntimeSkillPolicyContract {
	allowImplicitInvocation?: boolean;
	product?: string;
}

export interface RuntimeSkillMcpServerDependency {
	name: string;
	description?: string;
	transport?: string;
	url?: string;
	command?: string;
}

export interface RuntimeSkillDependenciesContract {
	/** Keep matching deferred tools active for the whole run, so loading the skill never changes the tool list. Tools must be registered on the agent. */
	tools?: string[];
	secrets?: string[];
	mcpServers?: RuntimeSkillMcpServerDependency[];
}

/** Where a reference skill's file lives: a path relative to the owning skill's directory. */
export interface RuntimeSkillReferenceLocation {
	owner: string;
	path: string;
}

/**
 * A reference skill is a `references/*.md` file with skill frontmatter. It is
 * hidden from the catalog and listed, with its description, when a parent
 * skill loads. It loads like any other skill.
 */
export interface RuntimeSkillReferenceContract {
	/** Skills that list this reference. The owner comes first. */
	parents?: string[];
	reference?: RuntimeSkillReferenceLocation;
	/** Ids of references owned by other skills that this skill also lists. */
	sharedReferences?: string[];
}

export interface RuntimeSkill extends RuntimeSkillIndexEntry, RuntimeSkillReferenceContract {
	id: string;
	instructions: string;
	sourceName?: string;
	path?: string;
	sourcePath?: string;
	directory?: string;
	sourceDirectory?: string;
	category?: string;
	allowedTools?: string[];
	interface?: RuntimeSkillInterfaceContract;
	policy?: RuntimeSkillPolicyContract;
	dependencies?: RuntimeSkillDependenciesContract;
	version?: string;
	license?: string;
	compatibility?: string;
	platforms?: string[];
	metadata?: Record<string, unknown>;
	linkedFiles?: RuntimeSkillLinkedFiles;
}

export interface RuntimeSkillRegistryEntry
	extends RuntimeSkillIndexEntry,
		RuntimeSkillReferenceContract {
	id: string;
	hash: string;
	sourceName?: string;
	path?: string;
	sourcePath?: string;
	directory?: string;
	sourceDirectory?: string;
	category?: string;
	allowedTools?: string[];
	interface?: RuntimeSkillInterfaceContract;
	policy?: RuntimeSkillPolicyContract;
	dependencies?: RuntimeSkillDependenciesContract;
	version?: string;
	license?: string;
	compatibility?: string;
	platforms?: string[];
	metadata?: Record<string, unknown>;
	linkedFiles: RuntimeSkillLinkedFiles;
}

export interface RuntimeSkillRegistry {
	schemaVersion: typeof RUNTIME_SKILL_REGISTRY_SCHEMA_VERSION;
	skillsHash: string;
	skills: RuntimeSkillRegistryEntry[];
}

export interface RuntimeSkillContent extends RuntimeSkillIndexEntry, RuntimeSkillReferenceContract {
	id: string;
	instructions: string;
	sourceName?: string;
	path?: string;
	sourcePath?: string;
	directory?: string;
	sourceDirectory?: string;
	category?: string;
	allowedTools?: string[];
	interface?: RuntimeSkillInterfaceContract;
	policy?: RuntimeSkillPolicyContract;
	dependencies?: RuntimeSkillDependenciesContract;
	version?: string;
	license?: string;
	compatibility?: string;
	platforms?: string[];
	metadata?: Record<string, unknown>;
	linkedFiles?: RuntimeSkillLinkedFiles;
}

export type RuntimeSkillLoader = (skillId: string) => Promise<RuntimeSkillContent | null>;

export interface RuntimeSkillFileContent {
	skillId: string;
	filePath: string;
	content: string;
	bytes?: number;
	sha256?: string;
}

export type RuntimeSkillFileLoader = (
	skillId: string,
	filePath: string,
	/** Keep failure details local to this read when calls run concurrently. */
	onError?: (error: RuntimeSkillLoadError) => void,
) => Promise<RuntimeSkillFileContent | null>;

export interface RuntimeSkillLoadError {
	message: string;
	/** The content is temporarily unavailable, so a later load can succeed. */
	retryable: boolean;
}

export interface RuntimeSkillSource {
	registry: RuntimeSkillRegistry;
	/** Keep these entries out of cached instructions. Send snapshots in user messages instead. */
	dynamicCatalog?: {
		skillIds: string[];
		/** Current availability and loading guidance for these skills. */
		notice?: string;
	};
	/**
	 * Skills whose content can change or be revoked while a thread is open, for
	 * example Hub skills. At each model call, the runtime tells the model when a
	 * loaded skill of this kind has a new hash or is no longer in the catalog.
	 */
	shouldAppendSkillUpdates?: (skillId: string) => boolean;
	/** Include the current skill in the update so the model can use it without another tool call. */
	includeSkillContentInUpdates?: boolean;
	/**
	 * Lazy setup that runs before a skill is loaded, not when the agent is built.
	 * It must not change catalog fields (id, name, description, category,
	 * recommendedToolGroups), because the catalog is rendered before it runs.
	 * Only load_skill calls it, so loadSkill and loadFile must not depend on it.
	 */
	prepare?: () => Promise<void>;
	loadSkill: RuntimeSkillLoader;
	loadFile?: RuntimeSkillFileLoader;
	getLoadError?: (skillId: string) => RuntimeSkillLoadError | undefined;
}

export interface RuntimeSkillValidationError {
	code: string;
	message: string;
	path?: string;
	field?: string;
	hint?: string;
}

export type RuntimeSkillValidationResult =
	| { ok: true; skill: RuntimeSkill }
	| { ok: false; errors: RuntimeSkillValidationError[] };
