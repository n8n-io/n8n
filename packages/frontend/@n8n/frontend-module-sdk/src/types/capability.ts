import type {
	CreateCredentialDto,
	EnvironmentsVersion,
	InstanceAiPrefillPayload,
	SelfHealingResultDetail,
} from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import type { Project } from '@n8n/rest-api-client';
import type {
	ICredentialsDecrypted,
	INode,
	INodeCredentials,
	INodeParameters,
	INodeTypeDescription,
} from 'n8n-workflow';
import type { ComputedRef, Ref } from 'vue';

/**
 * A typed key for a capability. `declareCapability()` is the only way to make
 * one, and the token is the only way to read or write its slot in the registry.
 */
export interface CapabilityToken<T> {
	/** Labels the capability in registry warnings and errors. */
	readonly key: string;
	/** Returned by `use()` when nothing is provided. Absent means `use()` throws. */
	readonly fallback?: T;
}

/**
 * The modal-open actions the shell provides to modules.
 *
 * Method syntax keeps the parameters bivariant, so the shell can provide openers
 * typed with the narrower `ModalKey` union without a cast.
 */
export interface ModalOpeners {
	openModal(name: string): void;
	openModalWithData(payload: { name: string; data: Record<string, unknown> }): void;
}

/**
 * Method syntax keeps the parameter bivariant, so the shell can provide a closer
 * typed with the narrower `ModalKey` union without a cast.
 */
export interface ModalCloser {
	closeModal(name: string): void;
}

/**
 * Prefetches the code of the given modals, in list order, after the calling
 * component mounts. A key with no lazy loader does nothing.
 *
 * `enabled` tells if the page can open the modals now. The prefetch starts when it
 * first returns true.
 */
export type ModalPrefetch = (
	keys: readonly string[],
	options?: { enabled?: () => boolean },
) => void;

export interface ProjectPermissions {
	/** The user's global scopes plus their scopes in the project. Reads reactive state, so call it in a `computed`. */
	scopesFor(projectId: string): Scope[];
	/** The current project, or the personal project when no project is open. */
	defaultProjectId?(): string | undefined;
	/** Whether the instance blocks writes (source control read-only branch). Reads reactive state. */
	isReadOnly(): boolean;
}

export type McpPreferencesEntryPoint = 'banner' | 'connection_row';

export type McpPreferencesEntrySource = McpPreferencesEntryPoint | 'connect_dialog';

export interface McpPreferencesEntryPoints {
	entryPoint(): McpPreferencesEntryPoint | undefined;
	trackExposure(): void;
	fetchPreferenceCount(): Promise<number>;
	isBannerDismissed(): boolean;
	dismissBanner(): void;
	trackEntryPointClicked(source: McpPreferencesEntrySource): void;
	trackPromptCopied(client: string): void;
}

/** The shell's local data worker: a SQLite database in the browser that holds server data. */
export interface DataWorker {
	/**
	 * Whether the data worker is on. The shell is then the only source of the data that the worker
	 * holds, which is the node types today. Read that data through the shell (`typeDescriptions`),
	 * and do not request it from the server.
	 */
	isEnabled(): boolean;
}

export interface McpExposeAllOffer {
	/** Whether the experiment is on for this user. Reads reactive state, so call it in a `computed`. */
	isEnabled(): boolean;
	/**
	 * Opens the expose-all modal when there is something to expose. Resolves `true`
	 * when the modal opened. `onExposed` runs after the user exposes everything.
	 */
	offer(onExposed: () => Promise<void> | void): Promise<boolean>;
}

export type SelfHealingChatInput = Pick<
	SelfHealingResultDetail,
	'resultId' | 'workflowId' | 'report' | 'outcome' | 'reviewState' | 'execution'
>;

/**
 * `started` means the chat opened and the report is on its way, so do not start it again.
 * `busy` and `failed` mean no chat started, so the caller can offer another try.
 */
export type SelfHealingChatStartOutcome = 'started' | 'busy' | 'failed' | 'unavailable';

export interface SelfHealingChatHandoff {
	available: ComputedRef<boolean>;
	/** Whether the Assistant is ready and the user can read the project. Reads reactive state, so call it in a `computed`. */
	canStart(projectId: string): boolean;
	/** Opens a chat in the project and sends the report through the normal Assistant handoff. */
	start(projectId: string, input: SelfHealingChatInput): Promise<SelfHealingChatStartOutcome>;
}

/** The project that the editor shows and the project lists of the sidebar. */
export interface ProjectContext {
	/** The project that the shell shows, or null. Reads reactive state, so call it in a `computed`. */
	currentProject(): Project | null;
	/** The project id of the route, else of the shown project. Reads reactive state. */
	currentProjectId(): string | undefined;
	/** The personal project of the current user, or null. Reads reactive state, so call it in a `computed`. */
	personalProject?(): Project | null;
	/** Shows a project that the server changed, for example after an Apply. */
	setCurrentProject(project: Project): void;
	/** Whether the license allows one more team project. Reads reactive state. */
	hasTeamProjectQuota(): boolean;
	/** Reloads the projects of the user, which the sidebar shows. */
	getMyProjects(): Promise<void>;
	/** Reloads the project counts, which the team project quota reads. */
	getProjectsCount(): Promise<void>;
	/** Reloads all projects of the instance. Only for users with the global `project:list` scope. */
	getAllProjects(): Promise<void>;
}

/** Where a credential or variable editor saves to. A `pending` project does not exist yet. */
export type ResourceEditorDestination =
	| { kind: 'resolved'; project: Project }
	| { kind: 'pending'; id: string; name: string; permissions: { create: boolean } };

export type CredentialPayload = ICredentialsDecrypted & Pick<CreateCredentialDto, 'description'>;

/** Opens the credential editor in manual mode. `createCredential` replaces the default save. */
export type CredentialEditorOptions = {
	initialName?: string;
	initialData?: Record<string, unknown>;
	destination?: ResourceEditorDestination;
	/** Shown above the form. Called on each render, so the text can change. */
	notice?: () => string;
	appendToBody?: boolean;
	hideAskAssistant?: boolean;
	usageScope?: 'project' | 'instance';
	onInitializeError?: (error: unknown) => void;
	/** Saves the credential and resolves its id. */
	createCredential?: (details: CredentialPayload, projectId: string) => Promise<string>;
};

/** A variable as the editor reads it from `/variables`. */
export interface EnvironmentVariable {
	id: string;
	key: string;
	value: string;
	project?: { id: string; name: string } | null;
}

/** The editor input for a new variable. A `null` or absent `projectId` creates a global variable. */
export interface CreateEnvironmentVariable {
	key: string;
	value: string;
	projectId?: string | null;
}

/** Opens the variable editor for a new variable. `onCreate` replaces the default save. */
export type VariableEditorOptions = {
	initialValues?: Pick<EnvironmentVariable, 'key' | 'value'>;
	fixedKey?: boolean;
	projectId?: string | null;
	destination?: ResourceEditorDestination;
	notice?: () => string;
	allowOnProtectedInstance?: boolean;
	appendToBody?: boolean;
	onCreate?: (variable: CreateEnvironmentVariable) => Promise<EnvironmentVariable>;
};

export type ResourceEditorKind = 'credential' | 'variable';

/** The shell's credential and variable editors, and the stores behind them. */
export interface ResourceEditors {
	/** Loads the credential types once. Resolves `true` when this instance knows the type. */
	hasCredentialType(type: string): Promise<boolean>;
	loadVariables(): Promise<void>;
	createVariable(variable: CreateEnvironmentVariable): Promise<EnvironmentVariable>;
	openCredentialEditor(type: string, options: CredentialEditorOptions): void;
	openVariableEditor(options: VariableEditorOptions): void;
	/** Reads reactive state, so watch it to see the editor close. */
	isEditorOpen(editor: ResourceEditorKind): boolean;
	closeEditor(editor: ResourceEditorKind): void;
}

export interface EnvironmentsVersionSwitch {
	busy: Ref<boolean>;
	/** Whether the user can switch the instance back to Environments. */
	canSwitchBack: ComputedRef<boolean>;
	/** Asks for confirmation, switches the instance and opens the settings page of the new version. */
	switchTo(version: EnvironmentsVersion): Promise<void>;
}

/** The Environments settings. They live in the source control preferences of the shell. */
export interface EnvironmentsSettings {
	/** The promotions module is active and the instance uses Environments v2. Reads reactive state. */
	isPromotionsEnabled(): boolean;
	/** The protected instance setting. Reads reactive state. */
	isProtected(): boolean;
	loadPreferences(): Promise<void>;
	setProtected(value: boolean): Promise<void>;
	/** Call during component setup, because the switch uses the router and the message box. */
	useVersionSwitch(): EnvironmentsVersionSwitch;
}

/** The node and credential types that the editor loaded. */
export interface TypeDescriptions {
	/** Loads the node and credential types once. */
	load(): Promise<void>;
	/** Every loaded version of every node type, with the generated tool variants. Reads reactive state. */
	nodeTypes(): INodeTypeDescription[];
	toolNodeTypes(): Promise<INodeTypeDescription[]>;
	/** `undefined` when the type is unknown or not loaded. Reads reactive state. */
	credentialTypeDisplayName(name: string): string | undefined;
}

/** The tag names of this instance. */
export interface TagNames {
	/** Loads the tags once. Resolves without tags when the user cannot list them. */
	load(): Promise<void>;
	/** Reads reactive state. `undefined` when the tag is unknown or not loaded. */
	nameOf(id: string): string | undefined;
}

export interface McpServerAssistantHandoff {
	/** Whether the Assistant is ready to open a thread on a custom MCP server. */
	available: ComputedRef<boolean>;
	/** Opens the Assistant on a new thread with the server as a tab. */
	openServer(input: {
		serverId: string;
		projectId: string;
		serverName?: string;
		prefill?: InstanceAiPrefillPayload;
	}): Promise<boolean>;
}

export interface AppAssistantHandoff {
	/** Whether the Assistant is ready to open an App thread. */
	available: ComputedRef<boolean>;
	/** Opens the newest Assistant thread linked to an App, or creates one. */
	openApp(input: { appId: string; projectId: string; appName?: string }): Promise<boolean>;
	/** Opens the Assistant empty state for a new App. */
	createApp(input: { appId: string; projectId: string }): Promise<void>;
}

export interface CreateSampleSubworkflowInput {
	projectId: string;
}

export interface CreatedSampleSubworkflow {
	id: string;
	name: string;
	/** ID of the Execute Workflow trigger node, so the caller can open the editor on it. */
	triggerNodeId: string;
}

/** Creates a new unpublished workflow from the sample sub-workflow template in the project. */
export type CreateSampleSubworkflow = (
	input: CreateSampleSubworkflowInput,
) => Promise<CreatedSampleSubworkflow>;

/** A skill that the skill picker can add to a target. */
export interface SkillPickerSkill {
	id: string;
	name: string;
	description: string;
	/** `instance`: the instance shares the skill with every project. */
	scope: 'project' | 'instance';
}

export interface SkillPickerOptions {
	/** What gets the skills. It sets the text of the modal and the telemetry source. */
	target: 'mcp_server';
	/** The project of the target. A new skill goes to this project or to the instance. */
	projectId: string;
	/** The skills that the target accepts. The modal calls it each time it opens. */
	listSkills(): Promise<SkillPickerSkill[]>;
	/** The skills of the target. Reads reactive state, so the modal marks them as added. */
	getAttachedSkills(): Array<{ id: string; name: string }>;
	/** Adds a skill to the target. Shows its own error and does not reject. */
	onAttach(skillId: string): Promise<void>;
}

/**
 * Opens the "Add skill" modal of the agent builder. The user adds a listed skill, or creates
 * one, and the new skill goes to the target in the same flow.
 */
export interface SkillPicker {
	open(options: SkillPickerOptions): Promise<void>;
}

/** A shared knowledge collection of the project, as the collection picker lists it. */
export interface CollectionPickerCollection {
	id: string;
	name: string;
	description: string | null;
	fileCount: number;
}

export interface CollectionPickerOptions {
	/** What gets the collections. It sets the rules of the modal, for example the sandbox check. */
	target: 'mcp_server';
	/** The project of the target. A new collection goes to this project. */
	projectId: string;
	/** The collections that the target accepts. The modal calls it each time it opens. */
	listCollections(): Promise<CollectionPickerCollection[]>;
	/** The ids of the collections of the target. Reads reactive state. */
	getAttachedCollectionIds(): string[];
	/** Adds a collection to the target. Shows its own error and resolves `false` when it fails. */
	onAttach(collectionId: string): Promise<boolean>;
	/** Removes a collection from the target. Shows its own error and resolves `false` when it fails. */
	onDetach(collectionId: string): Promise<boolean>;
}

/**
 * Opens the collection picker of the agent builder for a target that is not an agent. The user
 * adds and removes collections, creates one, or opens the collection settings.
 */
export interface CollectionPicker {
	open(options: CollectionPickerOptions): Promise<void>;
}

/** A stored knowledge file, as the file viewer shows it. */
export interface KnowledgeFileViewerFile {
	id: string;
	fileName: string;
	mimeType: string;
	fileSizeBytes: number;
}

export interface KnowledgeFileViewerOptions {
	/** Who owns the file. It sets the delete text and the telemetry source. */
	source: 'mcp_server';
	file: KnowledgeFileViewerFile;
	/** The stored text of the file. A PDF is its extracted text. Each open and each retry calls it. */
	loadContent(): Promise<{ content: string; truncated: boolean }>;
	/**
	 * Deletes the file after the user confirmed it in the viewer. Shows its own error and resolves
	 * `false` when it fails. Without it, the viewer has no delete button.
	 */
	onDelete?(): Promise<boolean>;
}

/**
 * Opens the knowledge file viewer of the agent builder, the viewer of agent files and collection
 * files, for a file that a module owns.
 */
export interface KnowledgeFileViewer {
	open(options: KnowledgeFileViewerOptions): Promise<void>;
}

export interface SkillViewerOptions {
	/** The ID of the saved skill. */
	skillId: string;
	/**
	 * Adds a remove action to the footer. The editor calls this and then closes. It does not
	 * wait for the result.
	 */
	onRemove?: () => void | Promise<void>;
	/** The label of the remove action. */
	removeLabel?: string;
	/** Abort this when the caller goes away, for example on unmount. The editor then does not open. */
	signal?: AbortSignal;
}

/**
 * Opens a saved skill in the skill editor of the shell. The editor is the same one that the
 * Skills hub and the agent builder use.
 */
export interface SkillViewer {
	/**
	 * Resolves `false` when the skill cannot load, so the caller can show a fallback. A call that
	 * a newer call replaces, or that the caller aborts, opens nothing and resolves `true`.
	 */
	open(options: SkillViewerOptions): Promise<boolean>;
}

/**
 * A narrow view of the workflow document of the shell, and of the active node of its node
 * details view (NDV). The `parameter-input-list` slot reads its node from both. A module that
 * edits values outside a workflow, such as a settings form, uses a temporary node here.
 *
 * Add a method only when a module needs it. This view must not copy the whole
 * `workflowDocument.store`.
 */
export interface WorkflowDocument {
	/** Removes a node with the same name, makes `node` the active NDV node, and adds `node`. */
	setActiveNode(node: INode): void;
	/** Writes `parameters` and the position [0, 0] to the node. */
	updateNodeParameters(nodeName: string, parameters: INodeParameters): void;
	/** Removes the node. Does nothing when the node does not exist. */
	removeNode(nodeName: string): void;
	/** Removes all nodes of the document. */
	removeAllNodes(): void;
	/** The credentials of the node, as the credential picker sets them. Reads reactive state, so call it in a `computed`. */
	nodeCredentials(nodeName: string): INodeCredentials | undefined;
	/** Clears the active NDV node. */
	clearActiveNode(): void;
	/** Loads the credential types and all credentials for the credential picker. */
	prepare(): Promise<void>;
	/** Marks the editor state as saved. */
	markStateClean(): void;
}

/**
 * Call during component setup. With `provide: true`, the component also provides the workflow
 * document to its children, so a `parameter-input-list` slot in it finds the document. Without
 * it, the component uses the document that it injects.
 */
export type UseWorkflowDocument = (options?: { provide?: boolean }) => WorkflowDocument;
