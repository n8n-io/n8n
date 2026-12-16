import {
	AGENT_EVALS_FLAG,
	AGENT_SANDBOX_FILES_FLAG,
	ASSISTANT_SKILLS_FLAG,
	CANVAS_NODE_CONTEXT_FLAG,
	CREDENTIAL_DESCRIPTIONS_FLAG,
	INSTANCE_AI_NODE_USAGE_FLAG,
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	CONFIG_EVALUATIONS_ENABLED_VARIANT,
	CONFIG_EVALUATIONS_FLAG,
	EVAL_COLLECTIONS_FLAG,
	GROUPS_WITH_TRIGGERS_FLAG,
	GROUPS_WITH_MANY_BOUNDARIES_FLAG,
	INSTANCE_AI_FOLDER_EXPLORATION_ENABLED_VARIANT,
	INSTANCE_AI_FOLDER_EXPLORATION_FLAG,
	KNOWLEDGE_COLLECTIONS_FLAG,
} from '@n8n/api-types';
import { getN8nVersion } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import type { PublicUser } from '@n8n/db';
import { Service } from '@n8n/di';
import type { Application } from 'express';
import { InstanceSettings } from 'n8n-core';
import type { FeatureFlagPayloads, FeatureFlags, ITelemetryTrackProperties } from 'n8n-workflow';
import type { AllFlagsOptions, FeatureFlagEvaluations, PostHog } from 'posthog-node';

/**
 * PostHog group type for instance-level properties.
 * Note: Aliased as "instance" on PostHog dashboard
 */
const POSTHOG_GROUP_TYPE_INSTANCE = 'company';

/** PostHog group type for instances in the new project. */
const POSTHOG_GROUP_TYPE_INSTANCE_NEW = 'instance';

/** The only instance group properties that the new project receives. */
const NEW_PROJECT_GROUP_PROPERTY_KEYS = [
	'n8n_deployment_type',
	'version_cli',
	'instance_created_at',
	'license_plan_name',
];

/** The new project never receives an email. */
const EMAIL_KEYS = ['user_email', 'email'];

const FLAGS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const EDITOR_INSTANCE_FLAGS = [
	CREDENTIAL_DESCRIPTIONS_FLAG,
	ASSISTANT_SKILLS_FLAG,
	AGENT_SANDBOX_FILES_FLAG,
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	KNOWLEDGE_COLLECTIONS_FLAG,
];

const SESSION_ID_MAX_LENGTH = 1000;

function sanitizeSessionId(value: string | undefined): string | undefined {
	const sanitized = value?.replace(/[^\x20-\x7E]/g, '').trim();
	return sanitized ? sanitized.slice(0, SESSION_ID_MAX_LENGTH) : undefined;
}

interface FeatureFlagData {
	featureFlags: FeatureFlags;
	featureFlagPayloads: FeatureFlagPayloads;
}

interface CachedFlags extends FeatureFlagData {
	expiresAt: number;
}

type FlagSource = 'legacy' | 'new';

const EMPTY_FLAG_DATA: FeatureFlagData = { featureFlags: {}, featureFlagPayloads: {} };

/** Supplies the analytics user ids that the new PostHog project uses as distinct ids. */
export interface NewProjectIdentityProvider {
	/** Returns the analytics user id of an n8n user, or `null` when the user has none. */
	distinctIdForUser(userId: string): Promise<string | null>;
}

@Service()
export class PostHogClient {
	private postHog?: PostHog;

	private newProject?: PostHog;

	private newProjectIdentity?: NewProjectIdentityProvider;

	private readonly flagsCache = new Map<string, CachedFlags>();

	constructor(
		private readonly instanceSettings: InstanceSettings,
		private readonly globalConfig: GlobalConfig,
	) {}

	async init() {
		const { enabled, posthogConfig } = this.globalConfig.diagnostics;
		// Eval instances must not draw a fresh flag rollout per instance; env overrides still apply.
		if (!enabled || this.globalConfig.instanceAi.evalInstance) {
			return;
		}

		const { PostHog } = await import('posthog-node');
		// In the `new` mode the legacy client only evaluates flags, so it sends no events.
		this.postHog = new PostHog(posthogConfig.apiKey, {
			host: posthogConfig.apiHost,
		});

		if (posthogConfig.projectMode !== 'legacy' && posthogConfig.newApiKey) {
			this.newProject = new PostHog(posthogConfig.newApiKey, {
				host: posthogConfig.newApiHost || posthogConfig.apiHost,
			});
		}
	}

	setNewProjectIdentity(provider: NewProjectIdentityProvider): void {
		this.newProjectIdentity = provider;
	}

	/** The legacy project receives events in the `legacy` and `dual` modes. */
	private get sendsToLegacy(): boolean {
		return this.globalConfig.diagnostics.posthogConfig.projectMode !== 'new';
	}

	setupExpressSessionContext(app: Application): void {
		const postHog = this.postHog;
		if (!postHog || this.globalConfig.deployment.type !== 'cloud') return;

		app.use((req, _res, next) => {
			const sessionId = sanitizeSessionId(req.get('x-posthog-session-id'));
			if (!sessionId) return next();

			postHog.withContext({ sessionId }, next);
		});
	}

	async stop(): Promise<void> {
		await Promise.all([this.postHog?.shutdown(), this.newProject?.shutdown()]);
	}

	track(payload: { userId: string; event: string; properties: ITelemetryTrackProperties }): void {
		// `Telemetry.track` composes `userId` as `<instanceId>#<user_id>` and falls back to the
		// bare instance id when the properties carry no `user_id`. Capturing that would create one
		// phantom person profile per instance (#32344), so the event is dropped here. It still
		// reaches RudderStack, which is why a backend event that forgets `user_id` goes missing
		// from PostHog alone. `Telemetry.warnAboutMissingUserId` reports that case.
		if (!payload.userId || payload.userId === this.instanceSettings.instanceId) return;

		const instanceId = payload?.properties?.instance_id;

		if (this.sendsToLegacy) {
			this.postHog?.capture({
				event: payload.event,
				distinctId: payload.userId,
				properties: payload.properties,
				...(typeof instanceId === 'string' && {
					groups: { [POSTHOG_GROUP_TYPE_INSTANCE]: instanceId },
				}),
			});
		}

		this.mirrorTrack(payload.event, payload.properties);
	}

	/**
	 * Sends the same event to the new project, with the analytics user id as the
	 * distinct id. An event with no user, or with a user that has no analytics
	 * user id, goes to no project. The send never blocks the caller and never
	 * throws.
	 */
	private mirrorTrack(event: string, properties: ITelemetryTrackProperties): void {
		const { newProject, newProjectIdentity } = this;
		const userId = properties?.user_id;
		if (!newProject || !newProjectIdentity || typeof userId !== 'string') return;

		const { instanceId } = this.instanceSettings;
		void newProjectIdentity
			.distinctIdForUser(userId)
			.then((distinctId) => {
				if (!distinctId) return;
				newProject.capture({
					event,
					distinctId,
					properties: Object.fromEntries(
						Object.entries(properties).filter(([key]) => !EMAIL_KEYS.includes(key)),
					),
					groups: { [POSTHOG_GROUP_TYPE_INSTANCE_NEW]: instanceId },
				});
			})
			.catch(() => {});
	}

	groupIdentify({
		instanceId,
		distinctId,
		properties,
	}: {
		instanceId: string;
		distinctId: string;
		properties: Record<string, string | number> | undefined;
	}): void {
		// PostHog refuses a `$groupidentify` that has no real person behind it
		if (!instanceId || !distinctId || !this.sendsToLegacy) return;

		this.postHog?.capture({
			distinctId,
			event: '$groupidentify',
			properties: {
				$group_type: POSTHOG_GROUP_TYPE_INSTANCE,
				$group_key: instanceId,
				$group_set: properties,
			},
			groups: {
				[POSTHOG_GROUP_TYPE_INSTANCE]: instanceId,
			},
		});
	}

	/**
	 * Sets the instance group properties in the new project. The analytics user
	 * id of the owner writes them, so the group has a real person behind it. The
	 * new project receives only the keys in `NEW_PROJECT_GROUP_PROPERTY_KEYS`.
	 */
	groupIdentifyNewProject({
		analyticsUserId,
		properties,
	}: {
		analyticsUserId: string;
		properties: Record<string, string | number | undefined>;
	}): void {
		const { instanceId } = this.instanceSettings;
		if (!this.newProject || !instanceId || !analyticsUserId) return;

		const groupSet = Object.fromEntries(
			Object.entries(properties).filter(
				([key, value]) => NEW_PROJECT_GROUP_PROPERTY_KEYS.includes(key) && value !== undefined,
			),
		);

		this.newProject.capture({
			distinctId: analyticsUserId,
			event: '$groupidentify',
			properties: {
				$group_type: POSTHOG_GROUP_TYPE_INSTANCE_NEW,
				$group_key: instanceId,
				$group_set: groupSet,
			},
			groups: { [POSTHOG_GROUP_TYPE_INSTANCE_NEW]: instanceId },
		});
	}

	/** Sends an event to the new project only, for example `analytics_id_replaced`. */
	captureForAnalyticsUser({
		analyticsUserId,
		event,
		properties,
	}: {
		analyticsUserId: string;
		event: string;
		properties: Record<string, unknown>;
	}): void {
		const { instanceId } = this.instanceSettings;
		this.newProject?.capture({
			distinctId: analyticsUserId,
			event,
			properties,
			...(instanceId && { groups: { [POSTHOG_GROUP_TYPE_INSTANCE_NEW]: instanceId } }),
		});
	}

	identify({
		distinctId,
		properties,
	}: { distinctId: string; properties: Record<string | number, unknown> | undefined }): void {
		if (!distinctId || !this.sendsToLegacy) return;

		this.postHog?.identify({
			distinctId,
			properties: properties ?? undefined,
		});
	}

	async getFeatureFlags(user: Pick<PublicUser, 'id' | 'createdAt'>): Promise<FeatureFlags> {
		return (await this.getFeatureFlagsAndPayloads(user)).featureFlags;
	}

	async getFeatureFlagForInstance(flagName: string): Promise<FeatureFlags[string]> {
		const flagNames = EDITOR_INSTANCE_FLAGS.includes(flagName) ? EDITOR_INSTANCE_FLAGS : [flagName];
		return (await this.getFeatureFlagsForInstance(flagNames))[flagName];
	}

	private async getFeatureFlagsForInstance(flagNames: string[]): Promise<FeatureFlags> {
		let data = EMPTY_FLAG_DATA;

		try {
			data = await this.evaluateInstanceFlags(flagNames);
		} catch {
			// Apply local overrides when PostHog is not available.
		}

		return this.applyEnvOverrides(data).featureFlags;
	}

	/**
	 * Instance flags have no person behind them. Spike: they stay on the legacy
	 * project in every mode, so the new project never sees a synthetic distinct id.
	 */
	private async evaluateInstanceFlags(flagKeys: string[]): Promise<FeatureFlagData> {
		const { instanceId } = this.instanceSettings;

		return await this.fetchFlagsFromPostHog({
			client: this.postHog,
			cacheKey: ['instance', instanceId, ...flagKeys].join('#'),
			distinctId: `${POSTHOG_GROUP_TYPE_INSTANCE}_${instanceId}`,
			options: { flagKeys, groups: { [POSTHOG_GROUP_TYPE_INSTANCE]: instanceId } },
		});
	}

	/**
	 * Reads user flags from the project that the mode names: the new project in
	 * the `new` mode, else the legacy project. When the new project decides, the
	 * flags on the legacy list still come from the legacy project.
	 * An experiment that started there keeps its users in their variants. If the
	 * legacy read fails, the flag keeps the value of the new project, which
	 * usually has no copy of it, so the flag is off.
	 */
	private async evaluateFromSources(
		requestedKeys: string[] | undefined,
		evaluate: (source: FlagSource, flagKeys?: string[]) => Promise<FeatureFlagData>,
	): Promise<FeatureFlagData> {
		const { projectMode } = this.globalConfig.diagnostics.posthogConfig;
		if (!this.newProject || projectMode !== 'new') {
			return await evaluate('legacy', requestedKeys);
		}

		const legacyKeys = this.legacyFlagKeys(requestedKeys);
		if (legacyKeys.length === 0) return await evaluate('new', requestedKeys);

		const [base, overlay] = await Promise.all([
			evaluate('new', requestedKeys),
			evaluate('legacy', legacyKeys).catch(() => EMPTY_FLAG_DATA),
		]);

		const featureFlags = { ...base.featureFlags };
		const featureFlagPayloads = { ...base.featureFlagPayloads };
		for (const key of legacyKeys) {
			if (!(key in overlay.featureFlags)) continue;
			featureFlags[key] = overlay.featureFlags[key];
			if (key in overlay.featureFlagPayloads) {
				featureFlagPayloads[key] = overlay.featureFlagPayloads[key];
			} else {
				delete featureFlagPayloads[key];
			}
		}
		return { featureFlags, featureFlagPayloads };
	}

	private legacyFlagKeys(requestedKeys?: string[]): string[] {
		const keys = this.globalConfig.diagnostics.posthogConfig.legacyFlagKeys
			.split(',')
			.map((key) => key.trim())
			.filter(Boolean);
		return requestedKeys ? keys.filter((key) => requestedKeys.includes(key)) : keys;
	}

	async getFeatureFlagsAndPayloads(
		user: Pick<PublicUser, 'id' | 'createdAt'>,
	): Promise<FeatureFlagData> {
		// Apply local overrides when PostHog is not available.
		let data = EMPTY_FLAG_DATA;
		try {
			data = await this.evaluateFromSources(
				undefined,
				async (source, flagKeys) => await this.evaluateUserFlags(user, source, flagKeys),
			);
		} catch {
			// Apply local overrides when PostHog is not available.
		}
		const overridden = this.applyEnvOverrides(data);
		// The editor and backend must use the same instance result.
		const instanceFlags = await this.getFeatureFlagsForInstance(EDITOR_INSTANCE_FLAGS);
		return {
			...overridden,
			featureFlags: {
				...overridden.featureFlags,
				...Object.fromEntries(
					EDITOR_INSTANCE_FLAGS.map((flag) => [flag, instanceFlags[flag] === true]),
				),
			},
		};
	}

	private async evaluateUserFlags(
		user: Pick<PublicUser, 'id' | 'createdAt'>,
		source: FlagSource,
		flagKeys?: string[],
	): Promise<FeatureFlagData> {
		const { instanceId } = this.instanceSettings;
		// Evaluation only. No system stores these values on a person.
		const personProperties = {
			created_at_timestamp: user.createdAt.getTime().toString(),
			instance_id: instanceId,
			version_cli: getN8nVersion(),
		};

		if (source === 'new') {
			const distinctId = await this.newProjectIdentity?.distinctIdForUser(user.id);
			if (!distinctId) return EMPTY_FLAG_DATA;

			return await this.fetchFlagsFromPostHog({
				client: this.newProject,
				cacheKey: ['new', distinctId, ...(flagKeys ?? [])].join('#'),
				distinctId,
				options: {
					personProperties,
					...(flagKeys && { flagKeys }),
					...(instanceId && { groups: { [POSTHOG_GROUP_TYPE_INSTANCE_NEW]: instanceId } }),
				},
			});
		}

		const distinctId = [instanceId, user.id].join('#');
		return await this.fetchFlagsFromPostHog({
			client: this.postHog,
			// A request for a few keys must not share a cache entry with the full set.
			cacheKey: [distinctId, ...(flagKeys ?? [])].join('#'),
			distinctId,
			options: {
				personProperties,
				...(flagKeys && { flagKeys }),
				...(instanceId && { groups: { [POSTHOG_GROUP_TYPE_INSTANCE]: instanceId } }),
			},
		});
	}

	private async fetchFlagsFromPostHog({
		client,
		cacheKey,
		distinctId,
		options,
	}: {
		client: PostHog | undefined;
		cacheKey: string;
		distinctId: string;
		options: AllFlagsOptions;
	}): Promise<FeatureFlagData> {
		if (!client) {
			return EMPTY_FLAG_DATA;
		}

		const cached = this.flagsCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return cached;
		}

		const evaluatedFlags = await client.evaluateFlags(distinctId, options);

		const data = this.resolveFeatureFlagData(evaluatedFlags);

		if (Object.keys(data.featureFlags).length > 0) {
			this.flagsCache.set(cacheKey, { ...data, expiresAt: Date.now() + FLAGS_CACHE_TTL_MS });
		}

		return data;
	}

	private resolveFeatureFlagData(evaluatedFlags: FeatureFlagEvaluations): FeatureFlagData {
		const featureFlags: FeatureFlags = {};
		const featureFlagPayloads: FeatureFlagPayloads = {};

		if (!evaluatedFlags || !Array.isArray(evaluatedFlags.keys)) {
			return { featureFlags, featureFlagPayloads };
		}

		for (const key of evaluatedFlags.keys) {
			try {
				featureFlags[key] = evaluatedFlags.getFlag(key);
				const payload = evaluatedFlags.getFlagPayload(key);
				if (payload !== undefined && payload !== null) {
					featureFlagPayloads[key] = payload;
				}
			} catch {}
		}

		return { featureFlags, featureFlagPayloads };
	}

	/** Applies local settings after PostHog. Dedicated feature settings take priority. */
	private applyEnvOverrides(data: FeatureFlagData): FeatureFlagData {
		const overrides = { ...this.globalConfig.featureFlags.override };

		if (this.globalConfig.evaluation.collectionsEnabled) {
			overrides[EVAL_COLLECTIONS_FLAG] = true;
		}

		// `088_config_evaluations` is multivariate — the enabled arm is the
		// `variant` string, not a boolean (`resolveExperimentGates` checks for it).
		if (this.globalConfig.evaluation.configEvalsEnabled) {
			overrides[CONFIG_EVALUATIONS_FLAG] = CONFIG_EVALUATIONS_ENABLED_VARIANT;
		}

		if (this.globalConfig.evaluation.agentEvalsEnabled) {
			overrides[AGENT_EVALS_FLAG] = true;
		}

		if (this.globalConfig.instanceAi.canvasNodeContextEnabled) {
			overrides[CANVAS_NODE_CONTEXT_FLAG] = true;
		}

		if (this.globalConfig.instanceAi.nodeUsageEnabled) {
			overrides[INSTANCE_AI_NODE_USAGE_FLAG] = true;
		}

		if (this.globalConfig.instanceAi.folderExplorationEnabled) {
			overrides[INSTANCE_AI_FOLDER_EXPLORATION_FLAG] =
				INSTANCE_AI_FOLDER_EXPLORATION_ENABLED_VARIANT;
		}

		if (this.globalConfig.workflows.groupsWithTriggersEnabled) {
			overrides[GROUPS_WITH_TRIGGERS_FLAG] = true;
		}

		if (this.globalConfig.workflows.groupsWithManyBoundariesEnabled) {
			overrides[GROUPS_WITH_MANY_BOUNDARIES_FLAG] = true;
		}

		if (Object.keys(overrides).length === 0) {
			return {
				featureFlags: data.featureFlags,
				featureFlagPayloads: data.featureFlagPayloads,
			};
		}

		const featureFlags = { ...data.featureFlags };
		const featureFlagPayloads = { ...data.featureFlagPayloads };

		for (const [key, override] of Object.entries(overrides)) {
			const value = typeof override === 'object' ? override.value : override;
			const payload = typeof override === 'object' ? override.payload : undefined;

			featureFlags[key] = value;
			if (payload === undefined || payload === null) {
				delete featureFlagPayloads[key];
			} else {
				featureFlagPayloads[key] = payload;
			}
		}

		return { featureFlags, featureFlagPayloads };
	}
}
