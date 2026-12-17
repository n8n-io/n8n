import { TelemetryProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { type OperationContext, User } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { CollaborationService } from '@/collaboration/collaboration.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { createWorkflow } from './mock.utils';
import { createUnpublishWorkflowTool } from '../tools/unpublish-workflow.tool';

describe('unpublish-workflow MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let workflowFinderService: WorkflowFinderService;
	let workflowService: WorkflowService;
	let telemetry: TelemetryProxy;
	let collaborationService: CollaborationService;

	beforeEach(() => {
		workflowFinderService = mockInstance(WorkflowFinderService);
		workflowService = mockInstance(WorkflowService);
		telemetry = mockInstance(TelemetryProxy, {
			track: vi.fn(),
		});
		collaborationService = mockInstance(CollaborationService, {
			ensureWorkflowEditable: vi.fn().mockResolvedValue(undefined),
			broadcastWorkflowUpdate: vi.fn().mockResolvedValue(undefined),
		});
	});

	describe('smoke tests', () => {
		test('creates tool correctly', () => {
			const tool = createUnpublishWorkflowTool(
				user,
				workflowFinderService,
				workflowService,
				telemetry,
				collaborationService,
			);

			expect(tool.name).toBe('unpublish_workflow');
			expect(tool.config).toBeDefined();
			expect(typeof tool.config.description).toBe('string');
			expect(tool.config.description).toContain('Unpublish');
			expect(tool.config.inputSchema).toBeDefined();
			expect(tool.config.outputSchema).toBeDefined();
			expect(typeof tool.handler).toBe('function');
		});

		// Unpublishing removes live triggers and external webhooks, like the Unpublish Agent tool
		test('declares annotations that match the Unpublish Agent tool', () => {
			const tool = createUnpublishWorkflowTool(
				user,
				workflowFinderService,
				workflowService,
				telemetry,
				collaborationService,
			);

			expect(tool.config.annotations).toEqual(
				expect.objectContaining({
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: true,
					openWorldHint: true,
				}),
			);
		});
	});

	describe('handler tests', () => {
		describe('workflow validation', () => {
			test('returns error response when workflow validation fails', async () => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(null);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				const result = await tool.handler(
					{ workflowId: 'any-workflow' },
					{} as Parameters<typeof tool.handler>[1],
				);

				expect(result.structuredContent).toMatchObject({
					success: false,
					workflowId: 'any-workflow',
					error: expect.any(String),
				});
			});
		});

		describe('write lock', () => {
			test('returns error when workflow has active write lock', async () => {
				const workflow = createWorkflow({ settings: { availableInMCP: true } });
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(workflow);
				(collaborationService.ensureWorkflowEditable as Mock).mockRejectedValue(
					new Error('Cannot modify workflow while it is being edited by a user in the editor.'),
				);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				const result = await tool.handler(
					{ workflowId: 'wf-1' },
					{} as Parameters<typeof tool.handler>[1],
				);

				expect(result.structuredContent).toMatchObject({
					success: false,
					error: expect.stringContaining('being edited by a user'),
				});
				expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
			});
		});

		describe('successful unpublish', () => {
			test('unpublishes workflow successfully', async () => {
				const workflow = createWorkflow({ settings: { availableInMCP: true } });
				const deactivatedWorkflow = { ...workflow, activeVersionId: null, active: false };

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(workflow);
				(workflowService.deactivateWorkflow as Mock).mockResolvedValue(deactivatedWorkflow);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				const result = await tool.handler(
					{ workflowId: 'wf-1' },
					{} as Parameters<typeof tool.handler>[1],
				);

				expect(result.structuredContent).toMatchObject({
					success: true,
					workflowId: 'wf-1',
				});

				expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(
					user,
					'wf-1',
					{ source: 'n8n-mcp' },
					{},
				);

				expect(collaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith('wf-1', user.id);
			});

			test('passes the operation context to the workflow service', async () => {
				const workflow = createWorkflow({ settings: { availableInMCP: true } });
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(workflow);
				(workflowService.deactivateWorkflow as Mock).mockResolvedValue(workflow);
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
					ctx,
				);
				await tool.handler({ workflowId: 'wf-1' }, {} as Parameters<typeof tool.handler>[1]);

				expect((workflowService.deactivateWorkflow as Mock).mock.calls[0][3]).toBe(ctx);
			});
		});

		describe('telemetry tracking', () => {
			test('tracks successful unpublish', async () => {
				const workflow = createWorkflow({ settings: { availableInMCP: true } });
				const deactivatedWorkflow = { ...workflow, activeVersionId: null, active: false };

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(workflow);
				(workflowService.deactivateWorkflow as Mock).mockResolvedValue(deactivatedWorkflow);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				await tool.handler({ workflowId: 'wf-1' }, {} as Parameters<typeof tool.handler>[1]);

				expect(telemetry.track).toHaveBeenCalledWith(
					'User called mcp tool',
					expect.objectContaining({
						user_id: 'user-1',
						tool_name: 'unpublish_workflow',
						parameters: { workflowId: 'wf-1' },
						results: {
							success: true,
							data: {
								workflow_id: 'wf-1',
							},
						},
					}),
				);
			});

			test('tracks failed unpublish with error reason', async () => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(null);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				await tool.handler(
					{ workflowId: 'missing-workflow' },
					{} as Parameters<typeof tool.handler>[1],
				);

				expect(telemetry.track).toHaveBeenCalledWith(
					'User called mcp tool',
					expect.objectContaining({
						user_id: 'user-1',
						tool_name: 'unpublish_workflow',
						parameters: { workflowId: 'missing-workflow' },
						results: {
							success: false,
							error: "Workflow not found or you don't have permission to access it.",
							error_reason: 'no_permission',
						},
					}),
				);
			});
		});

		describe('error handling', () => {
			test('handles WorkflowService errors gracefully', async () => {
				const workflow = createWorkflow({ settings: { availableInMCP: true } });
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(workflow);
				(workflowService.deactivateWorkflow as Mock).mockRejectedValue(
					new Error('Deactivation failed'),
				);

				const tool = createUnpublishWorkflowTool(
					user,
					workflowFinderService,
					workflowService,
					telemetry,
					collaborationService,
				);

				const result = await tool.handler(
					{ workflowId: 'wf-1' },
					{} as Parameters<typeof tool.handler>[1],
				);

				expect(result.structuredContent).toMatchObject({
					success: false,
					workflowId: 'wf-1',
					error: 'Deactivation failed',
				});
			});
		});
	});
});
