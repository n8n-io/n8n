import {
	AGENT_SAFE_TESTING_FLAG,
	AGENT_SAFE_TESTING_TEST_VARIANT,
	AGENTS_N8N_CHAT_FLAG,
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG,
	INSTANCE_AI_SETUP_PANEL_FLAG,
	RECOMMENDED_SKILLS_FLAG,
	RECOMMENDED_SKILLS_VARIANTS,
	SKILLS_DISCOVER_ENABLED_VARIANT,
	SKILLS_DISCOVER_FLAG,
	WORKFLOWS_IN_SKILLS_FLAG,
	UNPUBLISHED_WORKFLOWS_REMINDER_FLAG,
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_FLAG,
} from '@n8n/api-types';

function createExperiment<
	const TName extends string,
	const TVariants extends Record<string, string>,
>(name: TName, variants: TVariants): { name: TName } & TVariants;
function createExperiment<const TName extends string>(
	name: TName,
): { name: TName; control: 'control'; variant: 'variant' };
function createExperiment(name: string, variants?: Record<string, string>) {
	return { name, ...(variants ?? { control: 'control', variant: 'variant' }) } as const;
}

export const CANVAS_ZOOMED_VIEW_EXPERIMENT = createExperiment('canvas_zoomed_view');
export const NDV_IN_FOCUS_PANEL_EXPERIMENT = createExperiment('ndv_in_focus_panel');

export const EXTRA_TEMPLATE_LINKS_EXPERIMENT = createExperiment('034_extra_template_links');

export const TEMPLATE_ONBOARDING_EXPERIMENT = createExperiment('035_template_onboarding', {
	control: 'control',
	variantStarterPack: 'variant-starter-pack',
	variantSuggestedTemplates: 'variant-suggested-templates',
});

export const BATCH_11AUG_EXPERIMENT = createExperiment('37_onboarding_experiments_batch_aug11', {
	control: 'control',
	variantReadyToRun: 'variant-ready-to-run-workflows',
	variantReadyToRun2: 'variant-ready-to-run-workflows_v2',
	variantReadyToRun3: 'variant-ready-to-run-workflows_v3',
});

export const TEMPLATE_RECO_V2 = createExperiment('039_template_onboarding_v2');

export const READY_TO_RUN_V2_P3_EXPERIMENT = createExperiment('059_ready-to-run-worfklow_v2-3', {
	control: 'control',
	variant5: 'variant-5',
	variant6: 'variant-6',
});

export const PERSONALIZED_TEMPLATES_V3 = createExperiment('044_template_reco_v3');

export const COLLECTION_OVERHAUL_EXPERIMENT = createExperiment('048_collection_overhaul');

export const TEMPLATE_SETUP_EXPERIENCE = createExperiment('055_template_setup_experience');

export const AI_BUILDER_REVIEW_CHANGES_EXPERIMENT = createExperiment(
	'075_ai_builder_review_changes',
);

export const MERGE_ASK_BUILD_EXPERIMENT = createExperiment('076_merge_ask_build');

export const EXECUTION_LOGIC_V2_EXPERIMENT = {
	name: '062_execution_logic_v2',
	control: 'control',
	variant: 'variant',
};

export const CREDENTIALS_APP_SELECTION_EXPERIMENT = createExperiment(
	'065_credentials_app_selection',
);

export const FOCUSED_NODES_EXPERIMENT = createExperiment('064_focused_nodes');

export const RESOURCE_CENTER_EXPERIMENT = createExperiment('063_resource_center_1');

export const SIDEBAR_EXPANDED_EXPERIMENT = createExperiment('067_sidebar_expanded');

export const SETUP_PANEL = createExperiment('069_setup_panel', {
	control: 'control',
	variant: 'variant',
});

export const CODE_WORKFLOW_BUILDER_EXPERIMENT = createExperiment('071_coding_workflow_builder', {
	control: 'control',
	codeNoPinData: 'code-no-pin-data',
	codePinData: 'code-pin-data',
});

export const AI_BUILDER_SETUP_WIZARD_EXPERIMENT = createExperiment('079_ai_builder_setup_wizard');
export const WORKFLOW_CARD_MCP_TOGGLE_EXPERIMENT = createExperiment('086_workflow_card_mcp_toggle');
export const INSTANCE_AI_PROACTIVE_AGENT_EXPERIMENT = createExperiment(
	'082_instance_ai_proactive_agent',
);
// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
export const INSTANCE_AI_PROMPT_SUGGESTIONS_V2_EXPERIMENT = createExperiment(
	'085_instance_ai_prompt_suggestions_v2',
);
export const AA_EXPERIMENT_CHECK = createExperiment('078_experiment_check_aa');

export const CHAT_HUB_SEMANTIC_SEARCH_EXPERIMENT = createExperiment('077_chat_hub_semantic_search');

export const FLOATING_CHAT_HUB_PANEL_EXPERIMENT = createExperiment('078_floating_chat_hub_panel');
export const SURFACE_MCP_TO_NEW_CLOUD_USERS_EXPERIMENT = createExperiment(
	'081_surface_mcp_to_new_cloud_users',
	{
		control: 'control',
		variant1: 'variant-1',
		variant2: 'variant-2',
	},
);

export const EVALUATIONS_WIZARD_SIDEPANEL_EXPERIMENT = createExperiment('088_config_evaluations');
export const INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPERIMENT = createExperiment(
	'093_instance_ai_personalized_prompt_suggestions',
	{
		control: 'control',
		variantCards: 'variant-cards',
		variantList: 'variant-list',
	},
);

export const EXPOSE_ALL_WORKFLOWS_TO_MCP_EXPERIMENT = createExperiment(
	'095_expose_all_workflows_to_mcp',
);
export const TRIAL_INTRO_MODAL_EXPERIMENT = createExperiment('101_trial_intro_modal');
export const INLINE_AGENTS_EXPERIMENT = createExperiment('103_inline_agents');
export const INSTANCE_AI_FREE_NUDGE_EXPERIMENT = createExperiment('105_instance_ai_free_nudge', {
	control: 'control',
	variant1: 'variant-1',
	variant2: 'variant-2',
});

export const OPEN_WORKFLOW_IN_ASSISTANT_EXPERIMENT = createExperiment(
	'108_open_workflow_in_assistant',
);

// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
export const INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT = createExperiment(
	'142_aia_inspiration_from_taxonomy_v3',
	{
		control: 'control',
		variant: 'variant',
	},
);
// EOF Experiment cleanup

// Experiment cleanup (137_instance_ai_draft_workflow_preview)
export const INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT = createExperiment(
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG,
);
// EOF Experiment cleanup

export const INSTANCE_AI_SETUP_PANEL_EXPERIMENT = createExperiment(INSTANCE_AI_SETUP_PANEL_FLAG);

export const WORKFLOWS_IN_SKILLS_EXPERIMENT = createExperiment(WORKFLOWS_IN_SKILLS_FLAG);

/** Boolean flag. Shows the model training opt-out until the announcement goes out. */
export const MODEL_TRAINING_OPT_OUT_EXPERIMENT = createExperiment('149_model_training_opt_out');

// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
export const MCP_DISCOVERY_EXPERIMENT = createExperiment('123_surface_mcp_to_claude_trial_users');
// EOF Experiment cleanup
export const ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT = createExperiment(
	'139_enable_posthog_autocapture',
);

export const INSTANCE_AI_CLOUD_BROWSER_EXPERIMENT = createExperiment(
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
);

export const WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPERIMENT = createExperiment(
	'124_workflow_previews_above_assistant',
);

export const AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT = createExperiment(
	'120_agents_empty_state_templates',
	{
		control: 'control',
		test: 'test',
	},
);

export const AGENTS_N8N_CHAT_EXPERIMENT = createExperiment(AGENTS_N8N_CHAT_FLAG, {
	control: 'control',
	variantA: 'variant-a',
	variantB: 'variant-b',
	variantC: 'variant-c',
});

/**
 * Boolean flag, matched by instance and Cloud only. Its payload can set
 * `sampleRate` and `timeoutMs` for the shadow run.
 */
export const QUICKJS_EXPRESSION_SHADOW_EXPERIMENT = createExperiment(
	'126_quickjs_expression_shadow',
);

export const PREFERENCES_EMPTY_STATE_EXPERIMENT = createExperiment('127_preferences_empty_state', {
	control: 'control',
	examples: 'examples',
	assistant: 'assistant',
});

export const SKILLS_DISCOVER_EXPERIMENT = createExperiment(SKILLS_DISCOVER_FLAG, {
	control: 'control',
	variant: SKILLS_DISCOVER_ENABLED_VARIANT,
});

export const RECOMMENDED_SKILLS_EXPERIMENT = createExperiment(
	RECOMMENDED_SKILLS_FLAG,
	RECOMMENDED_SKILLS_VARIANTS,
);

/** Boolean flag. It gates the node version picker in the node settings. */
export const NODE_VERSION_PICKER_EXPERIMENT = createExperiment('154_node_version_picker');

export const MCP_PREFERENCES_ENTRY_POINTS_EXPERIMENT = createExperiment(
	'150_mcp_preferences_entry_points',
	{
		control: 'control',
		banner: 'banner',
		connectionRow: 'connection_row',
	},
);

export const AGENTS_INVOCATION_STEP_EXPERIMENT = createExperiment('153_agents_invocation_step');

/**
 * Runs agent test chats safely: sends and changes are held. The flag can be a boolean or an A/B
 * test. Read it with `useAgentSafeTestingFlag`, which accepts `true` and the `test` arm.
 */
export const AGENT_SAFE_TESTING_EXPERIMENT = createExperiment(AGENT_SAFE_TESTING_FLAG, {
	control: 'control',
	test: AGENT_SAFE_TESTING_TEST_VARIANT,
});

export const AGENT_TEST_SCENARIOS_EXPERIMENT = createExperiment('156_agent_test_scenarios');

/** Boolean flag. Shows the new model picker in the agent builder. */
export const AGENT_MODEL_PICKER_EXPERIMENT = createExperiment('172_agent_model_picker');

export const AGENT_BUILDER_FULL_WIDTH_AI_PANEL_EXPERIMENT = createExperiment(
	'162_agent_builder_full_width_ai_panel',
);
/** A/B test. The `variant` arm shows agent triggers first and restyles the trigger section. */
export const AGENT_TRIGGER_REDESIGN_EXPERIMENT = createExperiment('143_agent_trigger_redesign');
/** A/B test. The `variant` arm groups tools, sub-agents, and skills as sub-sections of Capabilities. */
export const AGENT_CAPABILITIES_SUBSECTIONS_EXPERIMENT = createExperiment(
	'157_agent_capabilities_subsections',
);

/** Per-instance rollout of custom MCP servers. Only `test` turns the feature on. */
export const CUSTOM_MCP_SERVERS_EXPERIMENT = createExperiment(CUSTOM_MCP_SERVERS_FLAG, {
	control: 'control',
	test: CUSTOM_MCP_SERVERS_FLAG_VARIANT,
});

// Experiment cleanup (157_new_cloud_onboarding_tracks)
/**
 * Splits new Cloud traffic into two tracks, one per onboarding experiment, so
 * their controls never mix. Each experiment flag depends on its own track.
 * n8n Cloud evaluates it at signup and saves the track on the Cloud account.
 * It assigns no treatment, so it is not in EXPERIMENTS_TO_TRACK.
 */
// The key and variants match the shared PostHog flag. The other track runs
// 162_onboarding_builds_prompt.
export const NEW_CLOUD_ONBOARDING_TRACKS = createExperiment('157_new_cloud_onboarding_tracks', {
	buildManually: 'build-manually',
	assistantPrompt: 'onboarding_builds_prompt',
});
// EOF Experiment cleanup

// Experiment cleanup (158_build_manually_by_default)
/**
 * n8n Cloud assigns the arm at signup and saves it on the Cloud account. The
 * experiment store reads it and tracks participation, so it is not in
 * EXPERIMENTS_TO_TRACK.
 */
export const BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT = createExperiment(
	'158_build_manually_by_default',
	{
		control: 'control',
		canvas: 'canvas',
		canvasComposer: 'canvas-composer',
	},
);
// EOF Experiment cleanup

// Experiment cleanup (162_onboarding_builds_prompt)
// Cloud assigns participation at signup. The editor only reports the treatment handoff.
export const ONBOARDING_BUILDS_PROMPT_EXPERIMENT = createExperiment('162_onboarding_builds_prompt');
// EOF Experiment cleanup

// Experiment cleanup (168_gateway_credits_top_up_nudges)
export const GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT = createExperiment(
	'168_gateway_credits_top_up_nudges',
);
// EOF Experiment cleanup

// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
export const UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT = createExperiment(
	UNPUBLISHED_WORKFLOWS_REMINDER_FLAG,
	{
		control: 'control',
		variant: 'variant',
	},
);
// EOF Experiment cleanup

// Experiment cleanup (171_gateway_credits_adoption_nudges)
export const GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT = createExperiment(
	'171_gateway_credits_adoption_nudges',
);
// EOF Experiment cleanup

// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
export const TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT = createExperiment(
	'167_trigger_picker_schedule_first',
);
// EOF Experiment cleanup

/**
 * With the flag on, the editor loads node types only through the local SQLite data worker
 * (`@/app/workers`). For local development only. Turn it on with one of these, then reload:
 * - Backend: start n8n with `N8N_FEATURE_FLAG_OVERRIDES='{"163_frontend_data_worker":true}'`.
 * - Browser console: `window.featureFlags.override('163_frontend_data_worker', true)`.
 */
export const FRONTEND_DATA_WORKER_EXPERIMENT = createExperiment('163_frontend_data_worker');

// Experiment cleanup (169_clarify_publishing)
export const CLARIFY_PUBLISHING_EXPERIMENT = createExperiment('169_clarify_publishing', {
	control: 'control',
	variantA: 'variant-a',
	variantB: 'variant-b',
});
// EOF Experiment cleanup

// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
export const MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT = createExperiment(
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_FLAG,
);
// EOF Experiment cleanup

export const FORCE_FIRST_WORKFLOW_EXPERIMENT = createExperiment('151_force_first_workflow');

export const EXPERIMENTS_TO_TRACK = [
	GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.name,
	GATEWAY_CREDITS_TOP_UP_NUDGES_EXPERIMENT.name,
	AGENT_BUILDER_FULL_WIDTH_AI_PANEL_EXPERIMENT.name,
	AGENT_TRIGGER_REDESIGN_EXPERIMENT.name,
	AGENT_CAPABILITIES_SUBSECTIONS_EXPERIMENT.name,
	CUSTOM_MCP_SERVERS_EXPERIMENT.name,
	FORCE_FIRST_WORKFLOW_EXPERIMENT.name,
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	MCP_DISCOVERY_EXPERIMENT.name,
	// EOF Experiment cleanup
	INSTANCE_AI_SETUP_PANEL_EXPERIMENT.name,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name,
	EXTRA_TEMPLATE_LINKS_EXPERIMENT.name,
	TEMPLATE_ONBOARDING_EXPERIMENT.name,
	BATCH_11AUG_EXPERIMENT.name,
	TEMPLATE_RECO_V2.name,
	READY_TO_RUN_V2_P3_EXPERIMENT.name,
	TEMPLATE_SETUP_EXPERIENCE.name,
	RESOURCE_CENTER_EXPERIMENT.name,
	EXECUTION_LOGIC_V2_EXPERIMENT.name,
	COLLECTION_OVERHAUL_EXPERIMENT.name,
	CREDENTIALS_APP_SELECTION_EXPERIMENT.name,
	SIDEBAR_EXPANDED_EXPERIMENT.name,
	SETUP_PANEL.name,
	CODE_WORKFLOW_BUILDER_EXPERIMENT.name,
	FOCUSED_NODES_EXPERIMENT.name,
	AI_BUILDER_REVIEW_CHANGES_EXPERIMENT.name,
	MERGE_ASK_BUILD_EXPERIMENT.name,
	AI_BUILDER_SETUP_WIZARD_EXPERIMENT.name,
	WORKFLOW_CARD_MCP_TOGGLE_EXPERIMENT.name,
	INSTANCE_AI_PROACTIVE_AGENT_EXPERIMENT.name,
	INSTANCE_AI_PROMPT_SUGGESTIONS_V2_EXPERIMENT.name,
	AA_EXPERIMENT_CHECK.name,
	CHAT_HUB_SEMANTIC_SEARCH_EXPERIMENT.name,
	FLOATING_CHAT_HUB_PANEL_EXPERIMENT.name,
	SURFACE_MCP_TO_NEW_CLOUD_USERS_EXPERIMENT.name,
	EVALUATIONS_WIZARD_SIDEPANEL_EXPERIMENT.name,
	INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPERIMENT.name,
	EXPOSE_ALL_WORKFLOWS_TO_MCP_EXPERIMENT.name,
	TRIAL_INTRO_MODAL_EXPERIMENT.name,
	PREFERENCES_EMPTY_STATE_EXPERIMENT.name,
	RECOMMENDED_SKILLS_EXPERIMENT.name,
	SKILLS_DISCOVER_EXPERIMENT.name,
	MCP_PREFERENCES_ENTRY_POINTS_EXPERIMENT.name,
	INLINE_AGENTS_EXPERIMENT.name,
	INSTANCE_AI_FREE_NUDGE_EXPERIMENT.name,
	OPEN_WORKFLOW_IN_ASSISTANT_EXPERIMENT.name,
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name,
	// EOF Experiment cleanup
	WORKFLOWS_IN_SKILLS_EXPERIMENT.name,
	INSTANCE_AI_CLOUD_BROWSER_EXPERIMENT.name,
	WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPERIMENT.name,
	AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.name,
	AGENTS_N8N_CHAT_EXPERIMENT.name,
	QUICKJS_EXPRESSION_SHADOW_EXPERIMENT.name,
	AGENTS_INVOCATION_STEP_EXPERIMENT.name,
	AGENT_SAFE_TESTING_EXPERIMENT.name,
	AGENT_TEST_SCENARIOS_EXPERIMENT.name,
	AGENT_MODEL_PICKER_EXPERIMENT.name,
	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name,
	// EOF Experiment cleanup
	// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
	TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.name,
	// EOF Experiment cleanup
	FRONTEND_DATA_WORKER_EXPERIMENT.name,
	// Experiment cleanup (169_clarify_publishing)
	CLARIFY_PUBLISHING_EXPERIMENT.name,
	// EOF Experiment cleanup
	// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.name,
	// EOF Experiment cleanup
];
