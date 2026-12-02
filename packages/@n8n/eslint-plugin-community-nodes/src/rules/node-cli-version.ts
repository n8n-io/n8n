import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import semver from 'semver';

import {
	createRule,
	findJsonProperty,
	getStringLiteralValue,
	getTopLevelObjectInJson,
} from '../utils/index.js';

const NODE_CLI_PACKAGE = '@n8n/node-cli';

/** The first release of `@n8n/node-cli` that can publish with npm provenance */
const MINIMUM_VERSION = '0.23.0';

/**
 * Whether a version or range can resolve to a version below 0.23.0, for
 * example `0.22.1`, `^0.22.0`, `<0.23.0`, `^0.22.0 || ^1.0.0` or the
 * prerelease `0.23.0-beta.1`. Values that name no version, like `*`, `x`,
 * `latest` or `workspace:*`, are not checked.
 */
function isBelowMinimumVersion(versionRange: string): boolean {
	if (!/\d/.test(versionRange) || semver.validRange(versionRange) === null) {
		return false;
	}

	const lowestVersion = semver.minVersion(versionRange);
	return lowestVersion !== null && semver.lt(lowestVersion, MINIMUM_VERSION);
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
