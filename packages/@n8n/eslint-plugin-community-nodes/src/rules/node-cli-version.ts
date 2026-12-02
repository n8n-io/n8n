import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

import {
	createRule,
	findJsonProperty,
	getStringLiteralValue,
	getTopLevelObjectInJson,
} from '../utils/index.js';

const NODE_CLI_PACKAGE = '@n8n/node-cli';

/** The first 0.x release of `@n8n/node-cli` that can publish with npm provenance */
const MINIMUM_MINOR_VERSION = 23;

/**
 * Whether a version or range starts below 0.23.0, for example `0.22.1`,
 * `^0.22.0` or `>=0.9.0`. Ranges that name no version, like `*`, `latest` or
 * `workspace:*`, are not checked.
 */
function isBelowMinimumVersion(versionRange: string): boolean {
	const match = /^[\^~>=<\s]*(\d+)\.(\d+)/.exec(versionRange);
	if (!match) {
		return false;
	}

	const [, major, minor] = match;
	return Number(major) === 0 && Number(minor) < MINIMUM_MINOR_VERSION;
}

export const NodeCliVersionRule = createRule({
	name: 'node-cli-version',
	meta: {
		type: 'suggestion',
		docs: {
			description: 'Require "@n8n/node-cli" in devDependencies to be 0.23.0 or later',
		},
		messages: {
			nodeCliVersionTooOld:
				'"@n8n/node-cli" is "{{ version }}", which is below 0.23.0. Version 0.23.0 is the first that publishes with npm provenance, so upgrade "@n8n/node-cli" to 0.23.0 or later.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		if (!context.filename.endsWith('package.json')) {
			return {};
		}

		return {
			ObjectExpression(node: TSESTree.ObjectExpression) {
				const root = getTopLevelObjectInJson(node);
				if (!root) {
					return;
				}

				const devDependencies = findJsonProperty(root, 'devDependencies')?.value;
				if (devDependencies?.type !== AST_NODE_TYPES.ObjectExpression) {
					return;
				}

				const nodeCli = findJsonProperty(devDependencies, NODE_CLI_PACKAGE);
				const version = nodeCli ? getStringLiteralValue(nodeCli.value) : null;
				if (!nodeCli || version === null || !isBelowMinimumVersion(version)) {
					return;
				}

				context.report({
					node: nodeCli.value,
					messageId: 'nodeCliVersionTooOld',
					data: { version },
				});
			},
		};
	},
});
