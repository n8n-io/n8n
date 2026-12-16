import { setN8nVersion } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import { InstanceSettings } from 'n8n-core';
import type { FeatureFlags } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { PostHogClient } from '../posthog-client';

interface FakeProject {
	apiKey: string;
	capture: ReturnType<typeof vi.fn>;
	evaluateFlags: ReturnType<typeof vi.fn>;
	shutdown: ReturnType<typeof vi.fn>;
}

const projects: FakeProject[] = [];

vi.mock('posthog-node', () => ({
	PostHog: class {
		constructor(apiKey: string) {
			const project: FakeProject = {
				apiKey,
				capture: vi.fn(),
				evaluateFlags: vi.fn(),
				shutdown: vi.fn(),
			};
			projects.push(project);
			return Object.assign(this, project);
		}
	},
}));

const evaluated = (flags: FeatureFlags) => ({
	keys: Object.keys(flags),
	getFlag: (key: string) => flags[key],
	getFlagPayload: () => undefined,
});

describe('PostHogClient project modes', () => {
	const instanceId = 'instance-1';
	const instanceSettings = mockInstance(InstanceSettings, { instanceId });
	const globalConfig = mock<GlobalConfig>({ logging: { level: 'debug' } });
	const user = { id: 'user-1', createdAt: new Date(0) };

	const identity = { distinctIdForUser: vi.fn() };

	const build = async () => {
		const client = new PostHogClient(instanceSettings, globalConfig);
		await client.init();
		client.setNewProjectIdentity(identity);
		const [legacyProject, newProject] = projects;
		return { client, legacyProject, newProject };
	};

	beforeAll(() => {
		setN8nVersion('1.2.3');
	});

	beforeEach(() => {
		projects.length = 0;
		vi.clearAllMocks();
		identity.distinctIdForUser.mockResolvedValue('new-id');
		globalConfig.diagnostics.enabled = true;
		globalConfig.instanceAi.evalInstance = false;
		globalConfig.featureFlags.override = {};
		globalConfig.diagnostics.posthogConfig = {
			apiKey: 'old-key',
			apiHost: 'old-host',
			newApiKey: 'new-key',
			newApiHost: 'new-host',
			projectMode: 'dual',
			legacyFlagKeys: '',
		};
	});

	it('creates no new project client when no new key is set', async () => {
		globalConfig.diagnostics.posthogConfig.newApiKey = '';

		await build();

		expect(projects.map((p) => p.apiKey)).toEqual(['old-key']);
	});

	it('creates no new project client in the legacy mode', async () => {
		globalConfig.diagnostics.posthogConfig.projectMode = 'legacy';

		await build();

		expect(projects.map((p) => p.apiKey)).toEqual(['old-key']);
	});

	describe('legacy mode', () => {
		it('sends events only to the legacy project, as before', async () => {
			globalConfig.diagnostics.posthogConfig.projectMode = 'legacy';
			const { client, legacyProject } = await build();

			client.track({
				userId: `${instanceId}#user-1`,
				event: 'Workflow saved',
				properties: { user_id: 'user-1', instance_id: instanceId },
			});

			expect(legacyProject.capture).toHaveBeenCalledTimes(1);
			expect(identity.distinctIdForUser).not.toHaveBeenCalled();
		});
	});

	describe('new mode', () => {
		beforeEach(() => {
			globalConfig.diagnostics.posthogConfig.projectMode = 'new';
		});

		it('sends events only to the new project', async () => {
			const { client, legacyProject, newProject } = await build();

			client.track({
				userId: `${instanceId}#user-1`,
				event: 'Workflow saved',
				properties: { user_id: 'user-1', instance_id: instanceId },
			});
			await vi.waitFor(() => expect(newProject.capture).toHaveBeenCalled());

			expect(legacyProject.capture).not.toHaveBeenCalled();
		});

		it('sends no legacy group or identify call', async () => {
			const { client, legacyProject } = await build();

			client.groupIdentify({ instanceId, distinctId: `${instanceId}#owner`, properties: {} });
			client.identify({ distinctId: `${instanceId}#owner`, properties: {} });

			expect(legacyProject.capture).not.toHaveBeenCalled();
		});
	});

	describe('events', () => {
		it('sends each event to both projects with their own ids and groups', async () => {
			const { client, legacyProject, newProject } = await build();

			client.track({
				userId: `${instanceId}#user-1`,
				event: 'Workflow saved',
				properties: { user_id: 'user-1', instance_id: instanceId, user_email: 'a@b.c' },
			});
			await vi.waitFor(() => expect(newProject.capture).toHaveBeenCalled());

			expect(legacyProject.capture).toHaveBeenCalledWith(
				expect.objectContaining({
					distinctId: `${instanceId}#user-1`,
					groups: { company: instanceId },
				}),
			);
			expect(newProject.capture).toHaveBeenCalledWith({
				event: 'Workflow saved',
				distinctId: 'new-id',
				properties: { user_id: 'user-1', instance_id: instanceId },
				groups: { instance: instanceId },
			});
		});

		it('sends an event with no user to no project', async () => {
			const { client, legacyProject, newProject } = await build();

			client.track({ userId: instanceId, event: 'Instance started', properties: {} });

			expect(legacyProject.capture).not.toHaveBeenCalled();
			expect(newProject.capture).not.toHaveBeenCalled();
			expect(identity.distinctIdForUser).not.toHaveBeenCalled();
		});

		it('sends nothing to the new project when the user has no id', async () => {
			identity.distinctIdForUser.mockResolvedValue(null);
			const { client, legacyProject, newProject } = await build();

			client.track({
				userId: `${instanceId}#user-1`,
				event: 'Workflow saved',
				properties: { user_id: 'user-1' },
			});
			await vi.waitFor(() => expect(identity.distinctIdForUser).toHaveBeenCalled());

			expect(legacyProject.capture).toHaveBeenCalledTimes(1);
			expect(newProject.capture).not.toHaveBeenCalled();
		});

		it('keeps the legacy project working when the id lookup fails', async () => {
			identity.distinctIdForUser.mockRejectedValue(new Error('database down'));
			const { client, legacyProject, newProject } = await build();

			expect(() =>
				client.track({
					userId: `${instanceId}#user-1`,
					event: 'Workflow saved',
					properties: { user_id: 'user-1' },
				}),
			).not.toThrow();
			await vi.waitFor(() => expect(identity.distinctIdForUser).toHaveBeenCalled());

			expect(legacyProject.capture).toHaveBeenCalledTimes(1);
			expect(newProject.capture).not.toHaveBeenCalled();
		});

		it('sends the legacy group call only to the legacy project', async () => {
			const { client, legacyProject, newProject } = await build();

			client.groupIdentify({
				instanceId,
				distinctId: `${instanceId}#owner`,
				properties: { version_cli: '2.0.0' },
			});

			expect(legacyProject.capture).toHaveBeenCalledWith(
				expect.objectContaining({ distinctId: `${instanceId}#owner` }),
			);
			expect(newProject.capture).not.toHaveBeenCalled();
		});

		it('writes only the allowed group keys to the new project, as the owner', async () => {
			const { client, newProject } = await build();

			client.groupIdentifyNewProject({
				analyticsUserId: 'owner-analytics-id',
				properties: {
					version_cli: '2.0.0',
					n8n_deployment_type: 'cloud',
					instance_created_at: '2026-01-01T00:00:00.000Z',
					license_plan_name: 'Community',
					n8n_host: 'secret.example.com',
				},
			});

			expect(newProject.capture).toHaveBeenCalledWith({
				distinctId: 'owner-analytics-id',
				event: '$groupidentify',
				properties: {
					$group_type: 'instance',
					$group_key: instanceId,
					$group_set: {
						version_cli: '2.0.0',
						n8n_deployment_type: 'cloud',
						instance_created_at: '2026-01-01T00:00:00.000Z',
						license_plan_name: 'Community',
					},
				},
				groups: { instance: instanceId },
			});
		});

		it('shuts both projects down', async () => {
			const { client, legacyProject, newProject } = await build();

			await client.stop();

			expect(legacyProject.shutdown).toHaveBeenCalled();
			expect(newProject.shutdown).toHaveBeenCalled();
		});
	});

	describe('flags', () => {
		beforeEach(() => {
			globalConfig.diagnostics.posthogConfig.legacyFlagKeys = '';
		});

		it('reads from the legacy project by default and leaves the new one alone', async () => {
			const { client, legacyProject, newProject } = await build();
			legacyProject.evaluateFlags.mockResolvedValue(evaluated({ exp_a: 'control' }));

			const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

			expect(featureFlags.exp_a).toBe('control');
			expect(newProject.evaluateFlags).not.toHaveBeenCalled();
		});

		it('ignores the legacy list in the dual mode', async () => {
			globalConfig.diagnostics.posthogConfig.legacyFlagKeys = 'exp_a';
			const { client, legacyProject, newProject } = await build();
			legacyProject.evaluateFlags.mockResolvedValue(evaluated({ exp_a: 'control' }));

			await client.getFeatureFlagsAndPayloads(user);

			expect(newProject.evaluateFlags).not.toHaveBeenCalled();
			expect(legacyProject.evaluateFlags).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ flagKeys: ['exp_a'] }),
			);
		});

		describe('when the new project is the source', () => {
			beforeEach(() => {
				globalConfig.diagnostics.posthogConfig.projectMode = 'new';
			});

			it('reads from the new project, on the new id and group', async () => {
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ exp_a: 'test' }));

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(featureFlags.exp_a).toBe('test');
				// Only the instance flags of the editor stay on the legacy project.
				expect(legacyProject.evaluateFlags).not.toHaveBeenCalledWith(
					`${instanceId}#user-1`,
					expect.anything(),
				);
				expect(newProject.evaluateFlags).toHaveBeenCalledWith(
					'new-id',
					expect.objectContaining({ groups: { instance: instanceId } }),
				);
			});

			it('keeps a flag on the legacy list in the legacy project', async () => {
				globalConfig.diagnostics.posthogConfig.legacyFlagKeys = 'exp_b';
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ gate: true }));
				legacyProject.evaluateFlags.mockResolvedValue(evaluated({ exp_b: 'control' }));

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(featureFlags).toMatchObject({ gate: true, exp_b: 'control' });
				expect(legacyProject.evaluateFlags).toHaveBeenCalledWith(
					`${instanceId}#user-1`,
					expect.objectContaining({ flagKeys: ['exp_b'], groups: { company: instanceId } }),
				);
			});

			it('takes the legacy value over a copy in the new project', async () => {
				globalConfig.diagnostics.posthogConfig.legacyFlagKeys = 'exp_b';
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ exp_b: 'test' }));
				legacyProject.evaluateFlags.mockResolvedValue(evaluated({ exp_b: 'control' }));

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(featureFlags.exp_b).toBe('control');
			});

			it('leaves the flag off when the legacy project fails', async () => {
				globalConfig.diagnostics.posthogConfig.legacyFlagKeys = 'exp_b';
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ gate: true }));
				legacyProject.evaluateFlags.mockRejectedValue(new Error('PostHog failed'));

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(featureFlags.gate).toBe(true);
				expect(featureFlags.exp_b).toBeUndefined();
			});

			it('gives no flags when the user has no id in the new project', async () => {
				identity.distinctIdForUser.mockResolvedValue(null);
				const { client, newProject } = await build();

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(newProject.evaluateFlags).not.toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({ personProperties: expect.anything() }),
				);
				expect(featureFlags.exp_a).toBeUndefined();
			});

			it('keeps instance flags in the legacy project', async () => {
				const { client, legacyProject, newProject } = await build();
				legacyProject.evaluateFlags.mockResolvedValue(evaluated({ inst_flag: true }));

				await expect(client.getFeatureFlagForInstance('inst_flag')).resolves.toBe(true);
				expect(newProject.evaluateFlags).not.toHaveBeenCalled();
				expect(legacyProject.evaluateFlags).toHaveBeenCalledWith(`company_${instanceId}`, {
					flagKeys: ['inst_flag'],
					groups: { company: instanceId },
				});
			});
		});
	});
});
