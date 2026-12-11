import { getMcpInstructions } from '../tools/workflow-builder/mcp-instructions';

describe('getMcpInstructions', () => {
	test('includes credential description guidance when builder is enabled', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: true });
		expect(instructions).toContain('list_credentials');
		expect(instructions).toContain('read their descriptions');
	});

	test('returns intro-only string when builder is disabled', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: false });
		expect(instructions).toContain('official MCP server for n8n');
		expect(instructions).not.toContain('gatewayCredits');
	});

	test('includes n8n credits hint when builder is enabled and n8n Connect is available', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isN8nConnectAvailable: true,
		});
		expect(instructions).toContain('nodes covered by Gateway credits');
		expect(instructions).toContain('gatewayCredits.nodes');
		expect(instructions).toContain('Gateway credits');
		expect(instructions).toContain('list_n8n_gateway_services');
	});

	test('omits n8n credits hint when n8n Connect is not available', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isN8nConnectAvailable: false,
		});
		expect(instructions).toContain('official MCP server for n8n');
		expect(instructions).not.toContain('Gateway credits');
		expect(instructions).not.toContain('gatewayCredits');
		expect(instructions).not.toContain('list_n8n_gateway_services');
	});

	test('omits n8n credits hint by default', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: true });
		expect(instructions).not.toContain('Gateway credits');
	});

	describe('workflow build steps', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: true });

		test('lists the build steps in order, then update and archive', () => {
			const markers = [
				'1. Read the SDK reference: You MUST call get_workflow_sdk_reference',
				'2. Get workflow best practices: Call get_workflow_best_practices',
				'3. Discover nodes: Call search_nodes',
				'4. Get type definitions: Call get_node_types',
				'5. Ground resource locator and load-options values:',
				'6. Create: Write the workflow code and call create_workflow_from_code',
				'Nodes that are not installed: search_nodes may list verified community nodes',
				'7. Update: Call update_workflow',
				'8. Archive: Call archive_workflow',
			];

			const positions = markers.map((marker) => instructions.indexOf(marker));

			expect(positions).not.toContain(-1);
			expect(positions).toEqual([...positions].sort((a, b) => a - b));
		});

		test('numbers the steps 1 to 8, with no sub-steps', () => {
			const stepLabels = [...instructions.matchAll(/^(\d+[a-z]?)\. /gm)].map((match) => match[1]);

			expect(stepLabels).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
		});

		test('tells the agent to read the full reference once', () => {
			expect(instructions).toContain(
				'call get_workflow_sdk_reference once, with no section (or read the n8n://workflow-sdk/reference resource), before writing workflow code',
			);
		});

		test('tells the agent to search and to get the node types once', () => {
			expect(instructions).toContain(
				'Call search_nodes once with every service and utility node you need',
			);
			expect(instructions).toContain('Call get_node_types once with ALL node IDs you plan to use');
		});

		test('tells the agent not to validate before it creates', () => {
			expect(instructions).toContain(
				'It validates the code before it saves, so do NOT send the code to validate_workflow or the nodes to validate_node_config first',
			);
			expect(instructions).toContain(
				'Use validate_workflow only to check code that must not be saved.',
			);
		});

		test('has no validate step', () => {
			expect(instructions).not.toMatch(/^\d+[a-z]?\. (Validate|Spot-check)/m);
			expect(instructions).not.toContain('re-validate until valid');
			expect(instructions).not.toContain('with the validated code');
		});

		test('tells the agent what to do when create fails or warns', () => {
			expect(instructions).toContain('If it returns an error, fix the code and call it again.');
			expect(instructions).toContain(
				'If it saves with `warnings`, repair them with update_workflow.',
			);
		});

		test('asks for a version name and description on create and on update, once each', () => {
			const createStep = instructions.slice(
				instructions.indexOf('6. Create:'),
				instructions.indexOf('Nodes that are not installed:'),
			);
			const updateStep = instructions.slice(
				instructions.indexOf('7. Update:'),
				instructions.indexOf('8. Archive:'),
			);

			expect(createStep).toContain(
				'Always set versionName (5 words or fewer) and versionDescription (a detailed summary of the version).',
			);
			expect(updateStep).toContain(
				'Always set versionName (5 words or fewer) and versionDescription (a detailed summary of the changes) on every call.',
			);
			expect(instructions.match(/Always set versionName/g)).toHaveLength(2);
		});

		test('lists the setNodeNotes operation once, in the update step', () => {
			expect(instructions.match(/setNodeNotes/g)).toHaveLength(1);
			expect(instructions.indexOf('setNodeNotes')).toBeGreaterThan(
				instructions.indexOf('7. Update:'),
			);
			expect(instructions.indexOf('setNodeNotes')).toBeLessThan(
				instructions.indexOf('8. Archive:'),
			);
		});

		test('keeps the guidance for nodes that are not installed', () => {
			expect(instructions).toContain('call install_community_node');
			expect(instructions).toContain(
				'Never write a workflow around an uninstalled node without telling the user it will not run yet.',
			);
		});

		test('puts the Gateway credits hint in the discover step', () => {
			const withConnect = getMcpInstructions({
				isBuilderEnabled: true,
				isN8nConnectAvailable: true,
			});

			expect(withConnect.indexOf('nodes covered by Gateway credits')).toBeGreaterThan(
				withConnect.indexOf('3. Discover nodes'),
			);
			expect(withConnect.indexOf('nodes covered by Gateway credits')).toBeLessThan(
				withConnect.indexOf('4. Get type definitions'),
			);
		});
	});

	describe('node groups pointer', () => {
		test('points the client to the groups reference', () => {
			const instructions = getMcpInstructions({
				isBuilderEnabled: true,
				isN8nConnectAvailable: true,
			});

			expect(instructions).toMatch(/group/i);
			// Points at the on-demand groups section of the SDK reference.
			expect(instructions).toContain('"groups"');
		});

		test('stays intro-only when the builder is disabled', () => {
			const instructions = getMcpInstructions({
				isBuilderEnabled: false,
				isN8nConnectAvailable: false,
			});

			expect(instructions).toContain('official MCP server for n8n');
			expect(instructions).not.toContain('"groups"');
		});
	});

	// CONTEXT-132 moved the preferences into the `get_user_preferences` tool. What stays
	// in the instructions is one caller-independent sentence pointing at it: clients that
	// defer tool descriptions never read the tool's own description before building.
	describe('preferences', () => {
		const HINT =
			'Before you create or modify anything in n8n — a workflow, an Agent, a data table, a folder — call get_user_preferences first and apply what it returns for the remainder of the task.';

		test('carries no preferences block, ever', () => {
			const instructions = getMcpInstructions({
				isBuilderEnabled: true,
				isUserPreferencesEnabled: true,
			});

			expect(instructions).not.toContain('<ai-preferences>');
			expect(instructions).not.toContain('Instance preferences');
			expect(instructions).not.toContain('Personal preferences');
		});

		test('names the tool only when it is registered for the caller', () => {
			expect(getMcpInstructions({ isBuilderEnabled: true })).not.toContain('get_user_preferences');
			expect(
				getMcpInstructions({ isBuilderEnabled: true, isUserPreferencesEnabled: true }),
			).toContain(HINT);
		});

		test('puts the pointer directly after the intro, before any build steps', () => {
			const instructions = getMcpInstructions({
				isBuilderEnabled: true,
				isAgentsEnabled: true,
				isUserPreferencesEnabled: true,
			});

			expect(instructions.indexOf(HINT)).toBeGreaterThan(
				instructions.indexOf('official MCP server for n8n'),
			);
			expect(instructions.indexOf(HINT)).toBeLessThan(
				instructions.indexOf('Choose the artifact before choosing build tools'),
			);
		});

		// Claude Code keeps only the first 2048 characters of the instructions and the full text
		// is over 9000, so a pointer below that line never arrives. This is what the ordering
		// test above is really protecting; assert it directly so a new section inserted above
		// the pointer fails here rather than silently in a client.
		test('lands inside the 2048-character budget a client may truncate to', () => {
			const instructions = getMcpInstructions({
				isBuilderEnabled: true,
				isN8nConnectAvailable: true,
				isAgentsEnabled: true,
				isUserPreferencesEnabled: true,
			});

			expect(instructions.length).toBeGreaterThan(2048);
			expect(instructions.indexOf(HINT) + HINT.length).toBeLessThan(2048);
		});

		test('shows the pointer even when the builder is disabled', () => {
			expect(
				getMcpInstructions({ isBuilderEnabled: false, isUserPreferencesEnabled: true }),
			).toContain(HINT);
		});
	});
});

describe('instance context', () => {
	it('names the resource and the tool when the surface is on', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: false,
			isInstanceContextEnabled: true,
		});

		expect(instructions).toContain('n8n://instance/context');
		expect(instructions).toContain('get_instance_context');
	});

	/** Every word here is paid for on every session, so an off surface costs nothing. */
	it('says nothing about it when the surface is off', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: false });

		expect(instructions).not.toContain('n8n://instance/context');
		expect(instructions).not.toContain('get_instance_context');
	});

	/**
	 * A client may keep only the opening of these instructions — Claude Code truncates at 2048
	 * characters — so a pointer below the cut never arrives and the surface goes undiscovered.
	 * The full text is well past the budget, which is what makes the position matter.
	 */
	it('keeps the pointer inside the 2048 characters a client may truncate to', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isInstanceContextEnabled: true,
		});

		const start = instructions.indexOf('Start with the instance');
		expect(start).toBeGreaterThan(-1);

		const end = instructions.indexOf('\n\n', start);
		expect(instructions.length).toBeGreaterThan(2048);
		expect(end).toBeLessThan(2048);
	});
});

describe('migration report', () => {
	it('points at the report tool and names the version when the tools are registered', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: false,
			migrationReportTargetVersion: 'v3',
		});

		expect(instructions).toContain('upgrading to n8n v3');
		expect(instructions).toContain('get_migration_report');
	});

	it('says nothing about it when the tools are not registered', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: true });

		expect(instructions).not.toContain('get_migration_report');
	});

	/** Same budget as the instance-context pointer, with every earlier hint switched on. */
	it('keeps the pointer inside the 2048 characters a client may truncate to', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isAgentsEnabled: true,
			isInstanceContextEnabled: true,
			isUserPreferencesEnabled: true,
			migrationReportTargetVersion: 'v3',
		});

		const start = instructions.indexOf('When the user asks about upgrading');
		expect(start).toBeGreaterThan(-1);

		const end = instructions.indexOf('\n\n', start);
		expect(end).toBeLessThan(2048);
	});
});

describe('custom MCP servers', () => {
	it('includes all custom MCP server tools and draft guidance when enabled', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isCustomMcpServersEnabled: true,
		});

		for (const toolName of [
			'list_custom_mcp_servers',
			'get_custom_mcp_server',
			'create_custom_mcp_server',
			'update_custom_mcp_server',
			'delete_custom_mcp_server',
			'list_custom_mcp_server_tool_candidates',
			'add_custom_mcp_server_workflow_tools',
			'add_custom_mcp_server_agent_tool',
			'add_custom_mcp_server_node_tool',
			'update_custom_mcp_server_tool',
			'remove_custom_mcp_server_tool',
		]) {
			expect(instructions).toContain(toolName);
		}
		expect(instructions).toContain('allowDraft=true');
		expect(instructions).toContain(
			'supported trigger (When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger)',
		);
	});

	it('omits custom MCP server guidance when disabled', () => {
		const instructions = getMcpInstructions({ isBuilderEnabled: true });

		expect(instructions).not.toContain('create_custom_mcp_server');
	});

	it('keeps custom MCP server guidance and earlier hints within the 2048-character budget', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			isAgentsEnabled: true,
			isInstanceContextEnabled: true,
			isUserPreferencesEnabled: true,
			migrationReportTargetVersion: 'v3',
			isCustomMcpServersEnabled: true,
		});

		const migrationStart = instructions.indexOf('When the user asks about upgrading');
		expect(migrationStart).toBeGreaterThan(-1);
		const migrationEnd = instructions.indexOf('\n\n', migrationStart);
		expect(migrationEnd).toBeLessThan(2048);

		const customStart = instructions.indexOf('Custom MCP servers:');
		expect(customStart).toBeGreaterThan(migrationEnd);
		const customEnd = instructions.indexOf('\n\n', customStart);
		expect(customEnd).toBeGreaterThan(customStart);
		expect(customEnd).toBeLessThan(2048);
		expect(customEnd).toBeLessThan(
			instructions.indexOf('Choose the artifact before choosing build tools'),
		);
	});
});

describe('minified instructions variant', () => {
	const CLIENT_INSTRUCTIONS_LIMIT = 2048;
	const allOptionsEnabled = {
		isBuilderEnabled: true,
		isN8nConnectAvailable: true,
		isAgentsEnabled: true,
		isInstanceContextEnabled: true,
		isUserPreferencesEnabled: true,
		migrationReportTargetVersion: 'v3',
		isCustomMcpServersEnabled: true,
		useMinifiedInstructions: true,
	};

	test('fits the whole text inside the 2048-character limit when every option is enabled', () => {
		expect(getMcpInstructions(allOptionsEnabled).length).toBeLessThanOrEqual(
			CLIENT_INSTRUCTIONS_LIMIT,
		);
	});

	test('includes credential description and group warning guidance when builder is enabled', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			useMinifiedInstructions: true,
		});
		expect(instructions).toContain('list_credentials');
		expect(instructions).toContain('pick by description');
		expect(instructions).toContain('fix non-[pre-existing] group warnings');
	});

	test('requires workflow best practices and scopes explore_node_resources to unknown IDs/options', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: true,
			useMinifiedInstructions: true,
		});
		expect(instructions).toContain('Always call get_workflow_best_practices');
		expect(instructions).toContain(
			'explore_node_resources only if a required ID/option is unknown (never to verify credentials or if ID/name given)',
		);
	});

	test('returns intro-only string when builder is disabled', () => {
		const instructions = getMcpInstructions({
			isBuilderEnabled: false,
			useMinifiedInstructions: true,
		});
		expect(instructions).toContain('official MCP server for n8n');
		expect(instructions).not.toContain('gatewayCredits');
		expect(instructions).not.toContain('group warnings');
	});

	test('includes n8n credits hint only when n8n Connect is available', () => {
		const withConnect = getMcpInstructions({
			isBuilderEnabled: true,
			isN8nConnectAvailable: true,
			useMinifiedInstructions: true,
		});
		expect(withConnect).toContain('gatewayCredits.nodes');
		expect(withConnect).toContain('Gateway credits');
		expect(withConnect).toContain('list_n8n_gateway_services');

		const withoutConnect = getMcpInstructions({
			isBuilderEnabled: true,
			isN8nConnectAvailable: false,
			useMinifiedInstructions: true,
		});
		expect(withoutConnect).not.toContain('Gateway credits');
		expect(withoutConnect).not.toContain('gatewayCredits');
		expect(withoutConnect).not.toContain('list_n8n_gateway_services');
	});

	test('names the workflow build tools in order', () => {
		const instructions = getMcpInstructions(allOptionsEnabled);
		const orderedTools = [
			'get_workflow_sdk_reference',
			'get_workflow_best_practices',
			'search_nodes',
			'get_node_types',
			'explore_node_resources',
			'create_workflow_from_code',
		];

		const positions = orderedTools.map((tool) =>
			instructions.indexOf(tool, instructions.indexOf('Workflow build:')),
		);

		expect(positions).not.toContain(-1);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
	});

	test('numbers the workflow build steps 1 to 5, with create as the last step', () => {
		const instructions = getMcpInstructions(allOptionsEnabled);
		const buildSteps = instructions.slice(instructions.indexOf('Workflow build:'));

		const stepLabels = [...buildSteps.matchAll(/(?:^|[ :])(\d+)\. /g)].map((match) => match[1]);

		expect(stepLabels).toEqual(['1', '2', '3', '4', '5']);
		expect(buildSteps).toContain('5. create_workflow_from_code with description');
	});

	// create_workflow_from_code runs the same parse and validation as validate_workflow,
	// so a validate call before it costs a round trip and a second copy of the code.
	test('tells the agent not to validate before it creates', () => {
		const instructions = getMcpInstructions(allOptionsEnabled);
		const buildStart = instructions.indexOf('Workflow build:');
		const createPosition = instructions.indexOf('create_workflow_from_code', buildStart);

		expect(instructions).toContain('it validates: do not call validate_workflow first');
		expect(instructions).toContain('on error fix and call again');
		// The only mention of a validate tool is the "do not call" clause of the create step.
		expect(instructions.indexOf('validate_workflow', buildStart)).toBeGreaterThan(createPosition);
		expect(instructions.match(/validate_workflow/g)).toHaveLength(1);
		expect(instructions).not.toContain('validate_node_config');
		expect(instructions).not.toContain('until valid');
	});

	test('routes the artifact before the Agent build starts with its reference', () => {
		const instructions = getMcpInstructions(allOptionsEnabled);
		const routingStart = instructions.indexOf('Choose the artifact first');
		const agentStart = instructions.indexOf('Agent build');

		expect(routingStart).toBeGreaterThan(-1);
		expect(agentStart).toBeGreaterThan(routingStart);
		expect(instructions.indexOf('get_agent_builder_reference first')).toBeGreaterThan(agentStart);
	});

	test('omits workflow tools when the builder is disabled', () => {
		const instructions = getMcpInstructions({ ...allOptionsEnabled, isBuilderEnabled: false });

		expect(instructions).not.toContain('Choose the artifact first');
		expect(instructions).not.toContain('get_workflow_sdk_reference');
		expect(instructions).toContain('get_agent_builder_reference');
	});

	test('omits Agent tools when Agents are disabled', () => {
		const instructions = getMcpInstructions({ ...allOptionsEnabled, isAgentsEnabled: false });

		expect(instructions).not.toContain('Choose the artifact first');
		expect(instructions).not.toContain('get_agent_builder_reference');
		expect(instructions).toContain('get_workflow_sdk_reference');
	});

	test('includes preferences, instance context, migration report, and custom MCP server hints', () => {
		const instructions = getMcpInstructions(allOptionsEnabled);

		expect(instructions).toContain('call get_user_preferences first');
		expect(instructions).toContain('n8n://instance/context');
		expect(instructions).toContain('get_instance_context');
		expect(instructions).toContain('For upgrading to n8n v3');
		expect(instructions).toContain('get_migration_report');
		expect(instructions).toContain('*_custom_mcp_server*');
		expect(instructions).toContain('create_custom_mcp_server');
		expect(instructions).toContain('MCP Server Trigger');
		expect(instructions).toContain('allowDraft=true');
	});
});
