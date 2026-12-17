import { ModuleRegistry } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, mockInstance } from '@n8n/backend-test-utils';
import { InstanceAiConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { AuthHandlerRegistry } from '@/auth/auth-handler.registry';
import { ControllerRegistry } from '@/controller.registry';
import { createMember } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { InstanceAiService } from '../../instance-ai.service';

mockInstance(ActiveWorkflowManager);
mockInstance(TelemetryProxy);
mockInstance(InstanceAiService);
Container.get(InstanceAiConfig).assistantAgentEnabled = false;
// Set before module init, as N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED=false does.
Container.get(InstanceAiConfig).workflowSuggestionsEnabled = false;

const server = setupTestServer({
	modules: ['instance-ai'],
	endpointGroups: [],
	setupTimeout: 30_000,
});

beforeAll(async () => {
	// `endpointGroups: []` skips module init, so run the init path that production uses.
	await Container.get(ModuleRegistry).initModules('main', ['instance-ai']);
	Container.get(ControllerRegistry).activate(server.app);
	await Container.get(AuthHandlerRegistry).init();
}, 60_000);

it('answers status requests with empty results when workflow suggestions are off at startup', async () => {
	const user = await createMember();
	const project = await createTeamProject('Team Project', user);
	const workflow = await createWorkflow({}, project);
	const agent = server.authAgentFor(user);

	const workflows = await agent
		.post('/self-healing/workflows/status')
		.send({ workflowIds: [workflow.id] })
		.expect(200);
	const executions = await agent
		.post('/self-healing/executions/status')
		.send({ executionIds: ['1'] })
		.expect(200);
	const status = await agent.get('/self-healing/status').expect(200);

	expect(workflows.body.data).toEqual({});
	expect(executions.body.data).toEqual({});
	expect(status.body.data).toMatchObject({ enabled: false, setupProjectId: null });
});
