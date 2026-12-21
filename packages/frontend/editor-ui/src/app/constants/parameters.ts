import type { IconName } from '@n8n/design-system';

export const DATA_TYPE_ICON_MAP = {
	['string']: 'text-aa',
	['number']: 'hash',
	['boolean']: 'toggles',
	date: 'calendar',
	array: 'list',
	object: 'box',
	file: 'file',
} satisfies Record<string, IconName>;

export const MAPPING_PARAMS = [
	'$binary',
	'$data',
	'$env',
	'$evaluateExpression',
	'$execution',
	'$ifEmpty',
	'$input',
	'$item',
	'$jmespath',
	'$fromAI',
	'$json',
	'$node',
	'$now',
	'$parameter',
	'$parameters',
	'$position',
	'$prevNode',
	'$resumeWebhookUrl',
	'$runIndex',
	'$today',
	'$vars',
	'$workflow',
	'$nodeVersion',
];

// A path that does not exist so that nothing is selected by default
export const nonExistingJsonPath = '_!^&*';

export const APPEND_ATTRIBUTION_DEFAULT_PATH = 'parameters.options.appendAttribution';

export const DRAG_EVENT_DATA_KEY = 'nodesAndConnections';

// Parameter input
export const CUSTOM_API_CALL_KEY = '__CUSTOM_API_CALL__';
