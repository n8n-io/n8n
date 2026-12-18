import type { BaseTextKey } from '@n8n/i18n';
import { describe, expect, it } from 'vitest';

import {
	TOOL_SEARCH_TOOL_NAME_KEY,
	WEB_SEARCH_TOOL_NAME_KEY,
	formatToolNameForDisplay,
	getToolNameTranslationKey,
	resolveToolNameForDisplay,
} from '../utils/toolDisplayName';

describe('formatToolNameForDisplay', () => {
	it('formats snake_case builder tool names as readable labels', () => {
		expect(formatToolNameForDisplay('create_skill')).toBe('Create skill');
		expect(formatToolNameForDisplay('resolve_llm')).toBe('Resolve LLM');
		expect(formatToolNameForDisplay('build_custom_tool')).toBe('Build custom tool');
		expect(formatToolNameForDisplay('update_memory')).toBe('Update memory');
	});

	it('also handles hyphenated names and extra whitespace', () => {
		expect(formatToolNameForDisplay('  search-nodes  ')).toBe('Search nodes');
		expect(formatToolNameForDisplay('ask__credential')).toBe('Ask credential');
	});

	it('returns an i18n key for native and fallback web search tool names', () => {
		expect(getToolNameTranslationKey('web_search')).toBe(WEB_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('anthropic.web_search')).toBe(WEB_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('anthropic.web_search_20250305')).toBe(
			WEB_SEARCH_TOOL_NAME_KEY,
		);
		expect(getToolNameTranslationKey('anthropic.web_search_20260209')).toBe(
			WEB_SEARCH_TOOL_NAME_KEY,
		);
		expect(getToolNameTranslationKey('openai.web_search')).toBe(WEB_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('openai.web_search_20270101')).toBe(WEB_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('custom_web_search')).toBeUndefined();
	});

	it('returns an i18n key for native tool search tool names', () => {
		expect(getToolNameTranslationKey('find_tools')).toBe(TOOL_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('anthropic.tool_search')).toBe(TOOL_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('anthropic.tool_search_2')).toBe(TOOL_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('openai.tool_search')).toBe(TOOL_SEARCH_TOOL_NAME_KEY);
		expect(getToolNameTranslationKey('anthropic.tool_search_bm25_20251119')).toBe(
			TOOL_SEARCH_TOOL_NAME_KEY,
		);
		expect(getToolNameTranslationKey('anthropic.tool_search_regex_20251119')).toBe(
			TOOL_SEARCH_TOOL_NAME_KEY,
		);
		expect(getToolNameTranslationKey('tool_search')).toBeUndefined();
	});

	it('returns translation keys for stable builder tool IDs', () => {
		expect(getToolNameTranslationKey('resolve_integration')).toBe(
			'instanceAi.tools.resolve_integration',
		);
		expect(getToolNameTranslationKey('get_node_types')).toBe('instanceAi.tools.get_node_types');
		expect(getToolNameTranslationKey('agent_builder_list_credentials')).toBe(
			'instanceAi.tools.list_credentials',
		);
		expect(getToolNameTranslationKey('list_workflows')).toBe('instanceAi.tools.list_workflows');
		expect(getToolNameTranslationKey('list_skills')).toBe('instanceAi.tools.list_skills');
		expect(getToolNameTranslationKey('read_skill')).toBe('instanceAi.tools.read_skill');
		expect(getToolNameTranslationKey('agent_builder_update_skill')).toBe(
			'instanceAi.tools.agent_builder_update_skill',
		);
	});

	it('resolves legacy builder tool names to the current translation key', () => {
		expect(getToolNameTranslationKey('agent_builder_get_node_types')).toBe(
			'instanceAi.tools.agent_builder_get_node_types',
		);
		expect(getToolNameTranslationKey('write_config')).toBe(
			'instanceAi.tools.agent_builder_write_config',
		);
		expect(getToolNameTranslationKey(' ask_questions ')).toBe('instanceAi.tools.ask_user');

		const translator = {
			baseText: (key: BaseTextKey) =>
				key === 'instanceAi.tools.agent_builder_write_config' ? 'Writing agent config' : key,
		};
		expect(resolveToolNameForDisplay('write_config', translator)).toBe('Writing agent config');
		expect(resolveToolNameForDisplay('agent_builder_write_config', translator)).toBe(
			'Writing agent config',
		);
	});

	it('resolves legacy question tools to the ask_user label', () => {
		expect(getToolNameTranslationKey('agent_builder_ask_questions')).toBe(
			'instanceAi.tools.ask_user',
		);
		expect(getToolNameTranslationKey(' ask_questions ')).toBe('instanceAi.tools.ask_user');

		const translations: Partial<Record<BaseTextKey, string>> = {
			'instanceAi.tools.ask_user': 'Asking user',
		};
		const translator = { baseText: (key: BaseTextKey) => translations[key] ?? key };
		expect(resolveToolNameForDisplay('agent_builder_ask_questions', translator)).toBe(
			'Asking user',
		);
		expect(resolveToolNameForDisplay('ask_user', translator)).toBe('Asking user');
		expect(resolveToolNameForDisplay('ask-user', translator)).toBe('Asking user');
	});

	it('drops the builder prefix from a fallback label', () => {
		const identity = { baseText: (key: BaseTextKey) => key };
		expect(resolveToolNameForDisplay('agent_builder_finish_setup', identity)).toBe('Finish setup');
		expect(resolveToolNameForDisplay('finish_setup', identity)).toBe('Finish setup');
	});

	it('returns an empty string for missing or blank names', () => {
		expect(formatToolNameForDisplay(undefined)).toBe('');
		expect(formatToolNameForDisplay('   ')).toBe('');
	});

	it('falls back to a humanized tool name when a translation key is missing', () => {
		expect(
			resolveToolNameForDisplay('agent_builder_search_nodes', { baseText: (key) => key }),
		).toBe('Search nodes');
	});

	it('preserves the translation context when resolving a tool name', () => {
		const translator = {
			translations: {
				[WEB_SEARCH_TOOL_NAME_KEY]: 'Web search',
			} as Partial<Record<BaseTextKey, string>>,
			baseText(key: BaseTextKey) {
				return this.translations[key] ?? key;
			},
		};

		expect(resolveToolNameForDisplay('web_search', translator)).toBe('Web search');
	});

	it('formats wakeup_timers tool calls as "Waking up in" or "Scheduled for" from scheduled output', () => {
		const translator = {
			baseText: (key: BaseTextKey, options?: { interpolate?: Record<string, string | number> }) => {
				if (key === 'agentSessions.waiting.wakingUpIn') {
					return `Waking up in ${options?.interpolate?.duration}`;
				}
				if (key === 'agentSessions.waiting.scheduledFor') {
					return `Scheduled for ${options?.interpolate?.time}`;
				}
				if (key === 'agents.chat.toolNames.wakeup') {
					return 'Scheduling';
				}
				if (key === 'agents.chat.toolNames.wakeupCancel') {
					return 'Cancelling wakeup';
				}
				if (key === 'agents.chat.toolNames.wakeupList') {
					return 'Checking schedule';
				}
				return key;
			},
		};

		const futureWakeAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
		expect(
			resolveToolNameForDisplay('wakeup_timers', translator, {
				status: 'scheduled',
				timerId: 'timer-1',
				wakeAt: futureWakeAt,
			}),
		).toBe('Waking up in 30m');

		expect(
			resolveToolNameForDisplay(
				'wakeup_timers',
				translator,
				{
					status: 'scheduled',
					timerId: 'timer-1',
					wakeAt: futureWakeAt,
				},
				new Date(),
				new Set(['timer-1']),
			),
		).toBe('Waking up in 30m');

		expect(
			resolveToolNameForDisplay(
				'wakeup_timers',
				translator,
				{
					status: 'scheduled',
					timerId: 'timer-1',
					wakeAt: futureWakeAt,
				},
				new Date(),
				new Set(),
			),
		).toMatch(/^Scheduled for /);

		expect(
			resolveToolNameForDisplay('wakeup_timers', translator, {
				status: 'scheduled',
				wakeAt: '2026-12-14T12:30:00.000Z',
			}),
		).toContain('Scheduled for Dec 14');

		expect(
			resolveToolNameForDisplay('wakeup_timers', translator, {
				status: 'ok',
				cancelled: true,
			}),
		).toBe('Cancelling wakeup');

		expect(
			resolveToolNameForDisplay('wakeup_timers', translator, {
				status: 'ok',
				timers: [],
			}),
		).toBe('Checking schedule');

		expect(resolveToolNameForDisplay('wakeup_timers', translator)).toBe('Scheduling');

		// Unit boundary rounding: 59.5s -> 1m, 59m30s -> 1h, 23h45m -> 1d
		const baseNow = new Date('2026-12-15T12:00:00.000Z');
		expect(
			resolveToolNameForDisplay(
				'wakeup_timers',
				translator,
				{ status: 'scheduled', wakeAt: new Date(baseNow.getTime() + 59_500).toISOString() },
				baseNow,
			),
		).toBe('Waking up in 1m');
		expect(
			resolveToolNameForDisplay(
				'wakeup_timers',
				translator,
				{ status: 'scheduled', wakeAt: new Date(baseNow.getTime() + 59.5 * 60_000).toISOString() },
				baseNow,
			),
		).toBe('Waking up in 1h');
		expect(
			resolveToolNameForDisplay(
				'wakeup_timers',
				translator,
				{
					status: 'scheduled',
					wakeAt: new Date(baseNow.getTime() + 23.75 * 3_600_000).toISOString(),
				},
				baseNow,
			),
		).toBe('Waking up in 1d');
	});
});
