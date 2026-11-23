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

describe('PostHogClient with a newProject project', () => {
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
			flagSource: 'legacy',
			legacyFlagKeys: '',
		};
	});

	it('creates no newProject client when no newProject key is set', async () => {
		globalConfig.diagnostics.posthogConfig.newApiKey = '';

		await build();

		expect(projects.map((p) => p.apiKey)).toEqual(['old-key']);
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

		it('sends nothing to the newProject project when the user has no id', async () => {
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

		it('keeps the legacyProject project working when the id lookup fails', async () => {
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

		it('writes only three group keys to the newProject project, as the system id', async () => {
			const { client, legacyProject, newProject } = await build();

			client.groupIdentify({
				instanceId,
				distinctId: `${instanceId}#owner`,
				properties: { version_cli: '2.0.0', n8n_deployment_type: 'cloud', license_plan: 'pro' },
			});

			expect(legacyProject.capture).toHaveBeenCalledWith(
				expect.objectContaining({ distinctId: `${instanceId}#owner` }),
			);
			expect(newProject.capture).toHaveBeenCalledWith(
				expect.objectContaining({
					distinctId: 'n8n-system',
					event: '$groupidentify',
					properties: {
						$group_type: 'instance',
						$group_key: instanceId,
						$group_set: { version_cli: '2.0.0', n8n_deployment_type: 'cloud' },
					},
				}),
			);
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

		it('ignores the legacy list while the legacy project is the source', async () => {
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
				globalConfig.diagnostics.posthogConfig.flagSource = 'new';
			});

			it('reads from the new project, on the new id and group', async () => {
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ exp_a: 'test' }));

				const { featureFlags } = await client.getFeatureFlagsAndPayloads(user);

				expect(featureFlags.exp_a).toBe('test');
				expect(legacyProject.evaluateFlags).not.toHaveBeenCalled();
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

			it('evaluates instance flags in the new project as the system id', async () => {
				const { client, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ inst_flag: true }));

				await client.getFeatureFlagForInstance('inst_flag');

				expect(newProject.evaluateFlags).toHaveBeenCalledWith('n8n-system', {
					flagKeys: ['inst_flag'],
					groups: { instance: instanceId },
				});
			});

			it('keeps an instance flag on the legacy list in the legacy project', async () => {
				globalConfig.diagnostics.posthogConfig.legacyFlagKeys = 'inst_flag';
				const { client, legacyProject, newProject } = await build();
				newProject.evaluateFlags.mockResolvedValue(evaluated({ inst_flag: false }));
				legacyProject.evaluateFlags.mockResolvedValue(evaluated({ inst_flag: true }));

				await expect(client.getFeatureFlagForInstance('inst_flag')).resolves.toBe(true);
				expect(legacyProject.evaluateFlags).toHaveBeenCalledWith(`company_${instanceId}`, {
					flagKeys: ['inst_flag'],
					groups: { company: instanceId },
				});
			});
		});
	});
});
