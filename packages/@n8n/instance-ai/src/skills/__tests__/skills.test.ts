import { createSkillLoadTool } from '@n8n/agents';
import { SPLIT_BUILDER_TOOLS } from '@n8n/api-types';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ALWAYS_LOADED_TOOL_NAMES } from '../../tools/tool-ids';
import { POST_BUILD_FLOW_CUES } from '../context-cues/post-build-flow.cues';
import { WORKFLOW_BUILDER_CUES } from '../context-cues/workflow-builder.cues';
import { INSTANCE_AI_SKILLS_DIR, loadInstanceAiSkills } from '../skills';

const ORIGINAL_ENABLED_MODULES = process.env.N8N_ENABLED_MODULES;
const AGENT_BUILDING_SKILL_IDS = ['agent-builder', 'intent-recognition'];

describe('Instance AI skills', () => {
	afterEach(() => {
		if (ORIGINAL_ENABLED_MODULES === undefined) {
			delete process.env.N8N_ENABLED_MODULES;
		} else {
			process.env.N8N_ENABLED_MODULES = ORIGINAL_ENABLED_MODULES;
		}
	});

	// `call_tool` only dispatches to DEFERRED tools, so a gate that sends an always-loaded
	// tool through it can only answer `not_found`. The model then falls back to `find_tools`,
	// which costs extra full-context round trips (INS-1394). This caught the
	// `n8n-docs` gates that went stale when INS-749 made the tool always-loaded.
	it('never tells the model to load an always-loaded tool', () => {
		const gatePatterns = [
			/(?:load|call|run)\s+`?([\w.-]+)`?\s+(?:via|through|with)\s+`?(?:load_tool|call_tool)/gi,
			/calling\s+`?([\w.-]+)`?,\s+(?:load|call|run) it (?:via|through|with)\s+`?(?:load_tool|call_tool)/gi,
		];
		const offenders: string[] = [];

		for (const file of skillMarkdownFiles()) {
			const content = readFileSync(join(INSTANCE_AI_SKILLS_DIR, file), 'utf-8');

			for (const pattern of gatePatterns) {
				for (const match of content.matchAll(pattern)) {
					const toolName = match[1];
					// "call it via call_tool" names the tool earlier; the second pattern catches it.
					if (toolName === 'it') continue;
					if (ALWAYS_LOADED_TOOL_NAMES.has(toolName)) {
						offenders.push(`${file} tells the model to load "${toolName}"`);
					}
				}
			}
		}

		expect(offenders).toEqual([]);
	});

	// Split tools keep their former names only as aliases for stored calls. A skill that
	// names one makes the model look up or guess a tool that is not in the tool catalog.
	it('never names a former multi-action tool that was split into one tool per action', () => {
		const formerNames = Object.keys(SPLIT_BUILDER_TOOLS).map((name) => name.replace(/[-]/g, '\\-'));
		const pattern = new RegExp(`\\b(${formerNames.join('|')})\\(action`, 'g');
		const offenders: string[] = [];

		for (const file of skillMarkdownFiles()) {
			const content = readFileSync(join(INSTANCE_AI_SKILLS_DIR, file), 'utf-8');
			for (const match of content.matchAll(pattern)) {
				offenders.push(`${file} names the former tool "${match[1]}"`);
			}
		}

		expect(offenders).toEqual([]);
	});

	it('points the workflow-builder skill at the SDK language reference', () => {
		const skill = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(skill).toContain('knowledge-base/reference/workflow-sdk-language.md');
	});

	// Code nodes were 19% of all nodes in production builds versus 10% in public
	// templates, and half of a sample were plain field shaping. The old rule ended
	// with an escape hatch ("if it makes it simpler, go ahead and use code node").
	it('prefers native nodes over Code nodes with no escape hatch', () => {
		const skill = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(skill).not.toMatch(/if it makes it simpler, go ahead and use code node/i);
		expect(skill).toContain('Native node first');
		expect(skill).toContain('Edit Fields (Set)');
		expect(skill).toContain('Native node mappings');
		// The Python bullet that follows the rule stays as it was.
		expect(skill).toContain(
			'Write Code nodes in JavaScript unless the user explicitly asks for Python.',
		);
	});

	// The builder agent has been observed recalling a pre-ADO-5627 `.group()` signature
	// with no description argument, so the call is spelled out in the skill itself
	// rather than only linked — a wrong prior is not corrected by a pointer.
	it('states the node-group call and points at the node-groups reference', () => {
		const skill = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(skill).toContain('knowledge-base/reference/node-groups.md');
		expect(skill).toContain('.group(name, members, { description })');
	});

	it('defers sticky and other SDK defects to the build source lint', () => {
		const skill = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(skill).toContain('unsolicited `sticky()`');
		expect(skill).toContain('The SDK source lint in `workflow_builder_build_workflow`');
		expect(skill).not.toMatch(/import \{\n(?:[^\n]*\n)*?\s*sticky,/);
	});

	// The object form `node({ type, version, config })` still builds, but it costs about
	// twice the tokens of the compact form. The builder skill shows the compact form only.
	it('shows only the compact SDK call form in the workflow-builder skill files', () => {
		const builderFiles = skillMarkdownFiles().filter((file) =>
			file.startsWith('workflow-builder/'),
		);
		const objectFormCall =
			/\b(?:node|trigger|ifElse|switchCase|merge|splitInBatches|tool|languageModel)\(\{/;

		expect(builderFiles.length).toBeGreaterThan(1);
		for (const file of builderFiles) {
			const content = readFileSync(join(INSTANCE_AI_SKILLS_DIR, file), 'utf-8');
			// Only `ts` blocks are SDK code. A tool input such as `execute_node` keeps the full shapes.
			const sdkSamples = [...content.matchAll(/```ts\n([\s\S]*?)```/g)]
				.map(([, sample]) => sample)
				.join('\n');
			expect({
				file,
				objectFormCall: objectFormCall.test(content),
				configInSample: sdkSamples.includes('config: {'),
				resourceLocatorFlagInSample: sdkSamples.includes('__rl: true'),
			}).toEqual({
				file,
				objectFormCall: false,
				configInSample: false,
				resourceLocatorFlagInSample: false,
			});
		}

		const skill = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(skill).toContain('node(type, name, parameters, options)');
	});

	// SDK code has the short node type. A tool input such as `get_node_types` has the full ID.
	it('opens a node-type cue gate for the short node type and for the full node ID', () => {
		const opens = (cueId: string, evidence: string) =>
			(WORKFLOW_BUILDER_CUES.cues.find(({ id }) => id === cueId)?.requiresAny ?? []).some(
				(needle) => evidence.toLowerCase().includes(needle.toLowerCase()),
			);

		expect(opens('polling-dedupe', "trigger('gmailTrigger', 'New Mail')")).toBe(true);
		expect(opens('polling-dedupe', '{"nodeTypes":["n8n-nodes-base.gmailTrigger"]}')).toBe(true);
		expect(opens('polling-dedupe', 'Use a Gmail trigger for new mail')).toBe(false);
		expect(opens('openai-output-shape', "node('langchain.openAi', 'Summarize')")).toBe(true);
		expect(opens('openai-output-shape', '"@n8n/n8n-nodes-langchain.openAi"')).toBe(true);
		expect(opens('openai-output-shape', "languageModel('langchain.lmChatOpenAi', 'M')")).toBe(
			false,
		);
		expect(opens('anthropic-output-shape', "node('langchain.anthropic', 'Claude')")).toBe(true);
		expect(opens('gemini-output-shape', "node('langchain.googleGemini', 'Gemini')")).toBe(true);
	});

	it('loads the bundled credential-recipe-research skill', () => {
		const source = loadInstanceAiSkills();
		const recipeResearch = source.registry.skills.find(
			(skill) => skill.name === 'credential-recipe-research',
		);

		expect(recipeResearch).toMatchObject({
			name: 'credential-recipe-research',
			recommendedToolGroups: ['workflows'],
		});
		expect(recipeResearch?.description).toContain('Load before composing');
		expect(recipeResearch?.description).toContain('credentialHints');
	});

	it('routes recipe composition through the research skill', () => {
		const postBuildFlow = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'references', 'post-build-flow.md'),
			'utf-8',
		);
		expect(postBuildFlow).toMatch(/load the\s+`credential-recipe-research` reference/);
	});

	it('lists only top-level skills in the catalog', () => {
		const source = loadInstanceAiSkills();
		const topLevel = source.registry.skills.filter((skill) => !skill.parents).map(({ id }) => id);

		expect(topLevel.sort()).toEqual([
			'agent-builder',
			'app-builder',
			'data-table-manager',
			'debugging-executions',
			'instance-awareness',
			'intent-recognition',
			'n8n-docs-assistant',
			'suggest-automations',
			'v3-migration',
			'workflow-builder',
		]);
	});

	it('asks focused questions before proposing an unclear app', async () => {
		const skill = await loadInstanceAiSkills().loadSkill('app-builder');

		expect(skill?.instructions).toContain('`ask_user` to clarify it');
		expect(skill?.instructions).not.toContain('additionalInstructions');
	});

	it('recommends the app builder only for the apps tool group', async () => {
		const skill = await loadInstanceAiSkills().loadSkill('app-builder');

		// A broad group such as `tools` would suggest the skill for requests that are not about apps.
		expect(skill?.recommendedToolGroups).toEqual(['apps']);
	});

	it('tells workflows where to read the app visitor', async () => {
		const skill = await loadInstanceAiSkills().loadSkill('app-builder');

		expect(skill?.instructions).toContain("$execution.customData.get('appVisitor')");
		expect(skill?.instructions).toContain('Read `appVisitor` only in a Code node');
		expect(skill?.instructions).toContain('By default, bind data tables to the app');
	});

	it('opens a newly created app before editing its files', async () => {
		const skill = await loadInstanceAiSkills().loadSkill('app-builder');

		expect(skill?.instructions).toContain('call `open_app` with the returned `app.id`');
	});

	it('builds the layout of a new app before it creates resources', async () => {
		const skill = await loadInstanceAiSkills().loadSkill('app-builder');

		expect(skill?.instructions).toContain('## Build order for a new app');
		expect(skill?.instructions).toContain('build and commit the app layout with empty data first.');
		expect(skill?.instructions).toContain(
			'Create data tables, workflows and agents only after that commit.',
		);
	});

	it('loads every reference file as a reference skill with a description', () => {
		const source = loadInstanceAiSkills();
		const referenceFiles = skillMarkdownFiles().filter((file) => file.includes('/references/'));

		expect(referenceFiles.length).toBeGreaterThan(0);
		for (const file of referenceFiles) {
			const [owner, , name] = file.split('/');
			const reference = source.registry.skills.find(
				(skill) => skill.id === name.replace(/\.md$/, ''),
			);
			expect(reference, file).toMatchObject({
				reference: { owner, path: `references/${name}` },
				description: expect.stringMatching(/\S/),
			});
		}
	});

	it('nests the workflow sub-steps under workflow-builder', async () => {
		const source = loadInstanceAiSkills();
		const workflowBuilderReferences = source.registry.skills
			.filter((skill) => skill.parents?.includes('workflow-builder'))
			.map(({ id }) => id)
			.sort();

		expect(workflowBuilderReferences).toEqual([
			'compositional-workflows',
			'config-eval-playbook',
			'config-evals',
			'credential-choices',
			'credential-recipe-research',
			'credential-setup-with-browser-use',
			'data-source-schemas',
			'error-workflows',
			'model-selection',
			'one-off-operations',
			'post-build-flow',
			'publishing',
			'service-selection',
			'trigger-input-data-shapes',
			'trigger-url-sharing',
		]);

		const loaded = skillLoadText(
			await createSkillLoadTool(source).handler?.({ skillId: 'workflow-builder' }, {}),
		);
		expect(loaded).toContain('[References');
		expect(loaded).toContain('- "post-build-flow": ');
		expect(loaded).not.toContain('[Linked files');
	});

	it.each(['credential-setup-with-browser-use', 'data-source-schemas'])(
		'shares the %s reference with agent-builder',
		async (referenceId) => {
			const source = loadInstanceAiSkills();
			const skill = source.registry.skills.find((entry) => entry.id === referenceId);

			expect(skill?.parents).toEqual(['workflow-builder', 'agent-builder']);
			expect(
				skillLoadText(
					await createSkillLoadTool(source).handler?.({ skillId: 'agent-builder' }, {}),
				),
			).toContain(`- "${referenceId}": `);
		},
	);

	it('loads the bundled data-table-manager skill and its linked files', async () => {
		expect(existsSync(INSTANCE_AI_SKILLS_DIR)).toBe(true);

		const source = loadInstanceAiSkills();
		const dataTableManager = source.registry.skills.find(
			(skill) => skill.name === 'data-table-manager',
		);

		expect(dataTableManager).toMatchObject({
			name: 'data-table-manager',
			platforms: ['daytona'],
			recommendedToolGroups: ['data_tables'],
		});
		expect(dataTableManager?.description).toContain(
			'Load before calling the data table tools or parse-file',
		);
		expect(dataTableManager?.description).toContain('what data tables do I have?');
		expect(dataTableManager?.description).toContain(
			'load before building or planning workflows that create or write to Data Tables',
		);
		expect(dataTableManager?.linkedFiles.references).toEqual([
			expect.objectContaining({ path: 'references/data-table-playbook.md' }),
		]);
		expect(dataTableManager?.linkedFiles.scripts).toEqual([]);

		const loadTool = createSkillLoadTool(source);
		const playbook = skillLoadText(
			await loadTool.handler?.(
				{ skillId: 'data-table-manager', filePath: 'references/data-table-playbook.md' },
				{},
			),
		);
		expect(playbook).toContain('[Reference of: "data-table-manager"]');
		expect(playbook).toContain('Fast Routing');

		const loaded = await source.loadSkill('data-table-manager');
		expect(loaded?.instructions).toContain('## Routing');
		expect(loaded?.instructions).toContain('For workflow builds that create or write Data Tables');
		expect(loaded?.instructions).toContain('`workflow-builder`');
		expect(loaded?.instructions).toContain('before `workflow_builder_build_workflow`');
	});

	it('loads the bundled config-evals reference and its playbook', async () => {
		const source = loadInstanceAiSkills();
		const configEvals = source.registry.skills.find((skill) => skill.name === 'config-evals');

		expect(configEvals).toMatchObject({
			name: 'config-evals',
			platforms: ['daytona'],
			recommendedToolGroups: ['tools', 'data_tables'],
			parents: ['workflow-builder'],
		});

		const loadTool = createSkillLoadTool(source);
		const configEvalsText = skillLoadText(
			await loadTool.handler?.({ skillId: 'config-evals' }, {}),
		);
		expect(configEvalsText).toContain('`config-eval-playbook` reference');

		const playbook = skillLoadText(
			await loadTool.handler?.({ skillId: 'config-eval-playbook' }, {}),
		);
		expect(playbook).toContain('Config Eval Playbook');
	});

	it('loads the bundled Agents module skills', async () => {
		const source = loadInstanceAiSkills();
		const loadTool = createSkillLoadTool(source);

		for (const skillId of AGENT_BUILDING_SKILL_IDS) {
			expect(source.registry.skills).toContainEqual(expect.objectContaining({ id: skillId }));
			await expect(source.loadSkill(skillId)).resolves.toMatchObject({ name: skillId });

			const loadResult = await loadTool.handler?.({ skillId }, {});
			expect(skillLoadText(loadResult)).toContain(`[Skill: "${skillId}"]`);
		}
	});

	it('loads every bundled skill whatever N8N_ENABLED_MODULES contains', async () => {
		const unset = await loadSkillsWithEnabledModules(undefined);
		const withoutAgents = await loadSkillsWithEnabledModules('instance-ai');

		expect(withoutAgents.registry.skillsHash).toBe(unset.registry.skillsHash);
		for (const skillId of AGENT_BUILDING_SKILL_IDS) {
			expect(unset.registry.skills).toContainEqual(expect.objectContaining({ id: skillId }));
		}
	});

	it('loads the bundled agent-builder skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'agent-builder');

		expect(skill).toBeDefined();

		const loaded = await source.loadSkill('agent-builder');
		expect(loaded?.instructions).toContain('## Agent UI labels');
		expect(loaded?.instructions).toContain('Sessions tab');
		expect(loaded?.instructions).toContain('Never say Runs tab');
		// The skill and task tools no longer carry the templates, so these load gates must stay.
		expect(loaded?.instructions).toContain('Load `agent-builder-target-skills`');
		expect(loaded?.instructions).toContain('Load `agent-builder-target-tasks`');
		// Agent builds search existing attachable skills before creating duplicates or writing procedures inline.
		expect(loaded?.instructions).toContain('attachableToAgentId');
		expect(loaded?.instructions).toContain('skills({ action: "list"');
	});

	it('loads the bundled Browser Use credential setup skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find(
			(entry) => entry.name === 'credential-setup-with-browser-use',
		);

		expect(skill?.name).toBe('credential-setup-with-browser-use');
		expect(skill?.recommendedToolGroups).toBeUndefined();
		expect(skill?.linkedFiles.references).toEqual([]);

		const loaded = await source.loadSkill('credential-setup-with-browser-use');
		expect(loaded?.instructions).toContain('Browser Use tools');
		expect(loaded?.instructions).toContain('browser_capture_secret');
		expect(loaded?.instructions).toContain('interactive: false');
		expect(loaded?.instructions).toContain('`ref`');
		expect(loaded?.instructions).toContain('`redactedKey`');
		expect(loaded?.instructions).toContain('same `credentialsKey`');
		expect(loaded?.instructions).toContain('`data`');
		expect(loaded?.instructions).toContain('`resolveData`');
		expect(loaded?.instructions).not.toMatch(/MCP|devtools/i);
	});

	it('loads the bundled n8n docs assistant skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'n8n-docs-assistant');

		expect(skill).toMatchObject({
			name: 'n8n-docs-assistant',
			recommendedToolGroups: ['credentials', 'nodes'],
		});
		// `n8n-docs` is always loaded, so the catalog must not ask the model to load it.
		expect(skill?.description).not.toContain('load_tool');
		expect(skill?.description).toContain(
			'credential setup questions — including which OAuth scopes or permissions a provider app needs',
		);
		expect(skill?.linkedFiles.references).toEqual([]);

		const loaded = await source.loadSkill('n8n-docs-assistant');
		expect(loaded?.instructions).not.toContain('load_tool');
		expect(loaded?.instructions).toContain('n8n-docs(action="lookup")');
		expect(loaded?.instructions).toContain('intent: "credential-setup"');
		expect(loaded?.instructions).toContain('oauthRedirectUrl');
		expect(loaded?.instructions).toContain('never ask them to paste secrets into chat');
		expect(loaded?.instructions).toContain('Source: [Page title](page URL)');
		expect(loaded?.instructions).toContain('Sources:');
		expect(loaded?.instructions).toContain('pages returned by `n8n-docs`');
	});

	it('loads the bundled workflow-builder skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'workflow-builder');

		expect(skill?.name).toBe('workflow-builder');
		expect(skill?.platforms).toBeUndefined();
		expect(skill?.recommendedToolGroups).toBeUndefined();
		expect(skill?.description).toContain('Load before calling workflow_builder_build_workflow');
		expect(skill?.description).not.toContain('Default path');
		expect(skill?.description).toContain('new one-off workflows');
		expect(skill?.description).toContain('Once the user wants a workflow, load it before you ask');
		expect(skill?.description).toContain(
			'For any other new workflow, load intent-recognition first when it is listed',
		);
		expect(skill?.description).not.toContain('workflow-sdk validate');
		expect(skill?.description).toContain('load data-table-manager first');

		const loaded = await source.loadSkill('workflow-builder');
		expect(loaded?.instructions).toContain('## Routing');
		expect(loaded?.instructions).toContain('workflow_builder_build_workflow');
		expect(loaded?.instructions).toContain('filePath');
		expect(loaded?.instructions).toContain('workspace_write_file');
		expect(loaded?.instructions).toContain(
			'Do not run a separate validation command before the build',
		);
		expect(loaded?.instructions).not.toContain('cli/index.js validate');
		expect(loaded?.instructions).toContain('workspace source file');
		expect(loaded?.instructions).toContain('`search_nodes` with `categories`');
		expect(loaded?.instructions).toContain('`search_nodes` with `query`/`queries`');
		expect(loaded?.instructions).toMatch(/prefer its app-specific trigger node/i);
		expect(loaded?.instructions).toContain("newCredential('Credential Name', 'credential-id')");
		expect(loaded?.instructions).toContain('Verification');
		expect(loaded?.instructions).toContain('Build/save success is not workflow-quality evidence');
		expect(loaded?.instructions).toContain('postBuildFlow.required: true');
		expect(loaded?.instructions).toContain('follow the inlined\n    `postBuildFlow.instructions`');
		expect(loaded?.instructions).toContain(
			'Do not call\n    `workflow_builder_verify_built_workflow` directly',
		);
		expect(loaded?.instructions).toContain('`get_workflow_as_code` with `workflowId`');
		expect(loaded?.instructions).toContain('n8n has no global error workflow setting');
		expect(loaded?.instructions).toContain('the `error-workflows` reference');
		expect(loaded?.instructions).toContain('settings.errorWorkflow');
		expect(loaded?.instructions).toContain(
			'knowledge-base/reference/workflow-builder-guardrails.md',
		);
		expect(loaded?.instructions).toContain('Prefer n8n sources over guessing');
		expect(loaded?.instructions).toContain('knowledge base');
		expect(loaded?.instructions).toContain('n8n-docs-assistant');
		expect(loaded?.instructions).toContain('node-types/index.txt');
		// Eval-driven rules arrive as retrieved context cues, not in the skill body.
		const builderCueText = WORKFLOW_BUILDER_CUES.cues.map(({ text }) => text).join('\n');
		// The path is set while building; sharing the URL happens after the build.
		expect(builderCueText).toContain('explicit, readable `path`');
		expect(loaded?.instructions).not.toContain('## Trigger URL Sharing');
		expect(loaded?.instructions).not.toContain('{formBaseUrl}/{path}');
		expect(loaded?.instructions).not.toContain('**Open chat** button');
		// URLs are shared after the build, from a reference post-build-flow points to.
		const postBuild = (await source.loadSkill('post-build-flow'))?.instructions ?? '';
		expect(postBuild).toContain('`trigger-url-sharing`');
		const urls = (await source.loadSkill('trigger-url-sharing'))?.instructions ?? '';
		expect(urls).toContain('# Trigger URL Sharing');
		expect(urls).toContain('{formBaseUrl}/{path}');
		expect(urls).toContain('**Open chat** button');
		expect(loaded?.instructions).toContain('make one\n`find_tools` call');
		expect(loaded?.instructions).toContain('in the same response as the\n`load_skill` call');
		expect(loaded?.instructions).toContain('the `credential-choices`');
		expect(loaded?.instructions).toContain(
			'never stop before the first\n`workflow_builder_build_workflow` call',
		);
		expect(builderCueText).toContain('inspect it first via `debugging-executions`');
		// The sandbox runs the published workflow-sdk, which does not yet warn about MOCK_OUTPUT_JSON_ENVELOPE.
		expect(builderCueText).toContain('mock `output` items are raw `$json` objects');
		expect(loaded?.instructions).toMatch(/inline setup card in the n8n\s+Assistant panel/);
		expect(loaded?.instructions).toContain(
			'never ask for\nsetup values before the first successful build',
		);
		expect(loaded?.instructions).toContain('.to(isImportant)');
		expect(loaded?.instructions).toContain('.onTrue(handleImportant)');
		expect(builderCueText).toContain(
			'Do NOT wire branches as standalone statements after `export default`',
		);
		expect(builderCueText).toContain('calls never reach the builder');
	});

	it('loads the bundled one-off-operations skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'one-off-operations');

		expect(skill?.description).toContain('one-off operations');
		expect(skill?.description).toContain('direct-one-off-build-succeeded');

		const loaded = await source.loadSkill('one-off-operations');
		// Normalize whitespace so assertions survive markdown re-wrapping.
		const flattened = loaded?.instructions.replace(/\s+/g, ' ');
		expect(flattened).toContain('executionIntent: "one-off"');
		expect(flattened).toContain('not required and never the completion criterion');
		expect(flattened).toContain('get_execution_node_output');
		expect(flattened).toContain('keep the workflow for future reuse or delete');
	});

	it('loads the bundled post-build-flow skill and trigger input reference', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'post-build-flow');

		expect(skill?.description).toContain('workflow-setup-required');
		expect(skill?.parents).toEqual(['workflow-builder']);

		const loaded = await source.loadSkill('post-build-flow');
		expect(loaded?.instructions).toContain('postBuildFlow.required: true');
		expect(loaded?.instructions).toContain('verificationReadiness.status === "ready"');
		expect(loaded?.instructions).toContain('verificationReadiness.status === "needs_setup"');
		expect(loaded?.instructions).toContain('verificationReadiness.status === "not_verifiable"');
		expect(loaded?.instructions).toContain('setupRequirement.status === "required"');
		expect(loaded?.instructions).toMatch(/inline setup card in\s+the n8n Assistant panel/);
		expect(loaded?.instructions).toContain('Mocked verification live-test follow-up');
		expect(loaded?.instructions).toContain(
			'Do not proactively offer, recommend, or mention publishing until a successful',
		);
		expect(loaded?.instructions).toContain(
			'Do not offer publishing as an alternative or describe the workflow as ready to\nuse or publish',
		);

		// Credential questions during setup live in the credential-choices reference.
		expect(loaded?.instructions).toContain('`credential-choices`');
		const credentialChoices = (await source.loadSkill('credential-choices'))?.instructions ?? '';
		expect(credentialChoices).toMatch(
			/Do not ask whether to build now and set up\s+credentials later/,
		);
		expect(credentialChoices).toMatch(
			/Let setup collect the choice when a service has multiple credentials of the\s+same type/,
		);
		expect(credentialChoices).toContain(
			'Ask which auth type to use when a service supports more than one** only for a\nstandalone credential request',
		);
		expect(credentialChoices).toMatch(
			/Skip the question and open setup\s+directly when the user named an auth type[\s\S]*check\s+existing credentials first[\s\S]*exactly one\s+candidate type[\s\S]*skip the question and\s+open setup for that type/,
		);
		expect(credentialChoices).toMatch(
			/In a\s+workflow build, never ask about the auth type, before or after the build/,
		);
		expect(loaded?.instructions).not.toContain('Credentials before build');
		expect(loaded?.instructions).toContain('`trigger-input-data-shapes`');
		expect(loaded?.instructions).toContain('load the `publishing` reference');
		expect(loaded?.instructions).toContain('load `error-workflows` and follow its');
		expect(loaded?.instructions.length).toBeLessThan(35_000);

		// Step-specific sections live in the reference that owns the step.
		const errorWorkflows = (await source.loadSkill('error-workflows'))?.instructions ?? '';
		expect(errorWorkflows).toContain(
			'ask once whether the user wants to build an error workflow for that workflow',
		);
		// These step rules moved to post-build-flow context cues.
		const cueText = POST_BUILD_FLOW_CUES.cues.map((cue) => cue.text).join('\n');
		expect(cueText).toContain('Do not replace it with a generic "anything else?"');
		expect(cueText).toContain('After setup with mocked evidence, ask only about the live test.');
		expect(errorWorkflows).toContain(
			'The error workflow must be published before it can be assigned',
		);
		expect(errorWorkflows).toContain('Continue the publish-before-assign flow');
		expect(errorWorkflows).toContain('settings.errorWorkflow');
		expect(errorWorkflows).toContain(
			'The opt-in must explicitly mention an error workflow and the target workflow\nname.',
		);
		expect(errorWorkflows).toContain(
			'Mention that n8n has\n   no global or instance-wide error workflow setting only when the user\n   explicitly asked about',
		);

		const publishing = (await source.loadSkill('publishing'))?.instructions ?? '';
		expect(publishing).toContain('A user-run execution satisfies the publishing gate only');
		expect(publishing).toContain('acknowledgeUnverified: true');
		expect(publishing).toContain('Fixing a workflow that is already published');
		expect(publishing).toContain(
			'Only run `publish_workflow` through `call_tool` when the user explicitly asks',
		);

		const recipes = (await source.loadSkill('credential-recipe-research'))?.instructions ?? '';
		expect(recipes).toContain('"suggestedName": "fal.ai API Key"');
		expect(recipes).not.toContain('load the\n`credential-recipe-research` skill');
		expect(recipes).toContain('`placeholders` — one entry per marker');

		const loadTool = createSkillLoadTool(source);
		const reference = skillLoadText(
			await loadTool.handler?.({ skillId: 'trigger-input-data-shapes' }, {}),
		);
		expect(reference).toContain('Do NOT wrap in `formFields`');
		expect(reference).toContain('{body, query, headers, params}');
		expect(reference).toMatch(/simulated downstream node can still\s+look green/);
	});

	it('loads the bundled instance-awareness skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'instance-awareness');

		expect(skill).toBeDefined();

		const loaded = await source.loadSkill('instance-awareness');
		expect(loaded?.instructions).toContain('<instance-context>');
	});

	it('loads the bundled debugging-executions skill', async () => {
		const source = loadInstanceAiSkills();
		const skill = source.registry.skills.find((entry) => entry.name === 'debugging-executions');

		expect(skill?.recommendedToolGroups).toEqual(['executions', 'workflows']);

		const loaded = await source.loadSkill('debugging-executions');
		expect(loaded?.instructions).toContain('debug_execution');
		expect(loaded?.instructions).toContain('get_resolved_node_parameters(executionId, nodeName)');
		expect(loaded?.instructions).toContain('unreconstructable-context');
		expect(loaded?.instructions).toContain('do this unprompted');
		expect(loaded?.instructions).toContain('## Before you name a cause');
		expect(loaded?.instructions).toContain('test_credential');
		expect(skill?.description).toContain('a live run you started');
	});
});

describe('knowledge base paths in skills', () => {
	it('uses paths relative to the workspace root, with no variables to substitute', () => {
		for (const file of skillMarkdownFiles()) {
			const content = readFileSync(join(INSTANCE_AI_SKILLS_DIR, file), 'utf-8');
			expect({ file, hasVariable: /\$\{[A-Z_]+\}/.test(content) }).toEqual({
				file,
				hasVariable: false,
			});
		}
		const builder = readFileSync(
			join(INSTANCE_AI_SKILLS_DIR, 'workflow-builder', 'SKILL.md'),
			'utf-8',
		);
		expect(builder).toContain('`knowledge-base/index.json`');
	});
});

/** Skill and reference markdown files, relative to the skills directory. */
function skillMarkdownFiles(): string[] {
	return readdirSync(INSTANCE_AI_SKILLS_DIR, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.flatMap(({ name }) => {
			const referencesDir = join(INSTANCE_AI_SKILLS_DIR, name, 'references');
			const references = existsSync(referencesDir)
				? readdirSync(referencesDir)
						.filter((file) => file.endsWith('.md'))
						.map((file) => `${name}/references/${file}`)
				: [];
			const skill = existsSync(join(INSTANCE_AI_SKILLS_DIR, name, 'SKILL.md'))
				? [`${name}/SKILL.md`]
				: [];
			return [...skill, ...references];
		});
}

function skillLoadText(output: unknown): string {
	const record = output as { type?: string; value?: Array<{ type: string; text: string }> };
	if (record?.type !== 'content' || !Array.isArray(record.value)) {
		throw new Error(`Expected content-form skill load output, got: ${JSON.stringify(output)}`);
	}
	return record.value.map((part) => part.text).join('\n');
}

async function loadSkillsWithEnabledModules(enabledModules: string | undefined) {
	vi.resetModules();
	if (enabledModules === undefined) {
		delete process.env.N8N_ENABLED_MODULES;
	} else {
		process.env.N8N_ENABLED_MODULES = enabledModules;
	}

	const { loadInstanceAiSkills } = await import('../skills.js');
	return loadInstanceAiSkills();
}
