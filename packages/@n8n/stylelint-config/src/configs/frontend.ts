import type { Config } from 'stylelint';
import { baseConfig } from './base.js';

// The frontend packages enforce the CSS variable naming that `baseConfig` only reports.
export const frontendConfig: Config = {
	...baseConfig,
	rules: {
		...baseConfig.rules,
		'@n8n/css-var-naming': [true, { severity: 'error' }],
	},
};

export default frontendConfig;
