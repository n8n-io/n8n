/**
 * Secret key detection guardrail module.
 *
 * This module provides functions and configuration for detecting potential API keys,
 * secrets, and credentials in text. It includes entropy and diversity checks, pattern
 * recognition, and a guardrail check_fn for runtime enforcement.
 */

import { safeRegex } from 'n8n-workflow';

import type { CreateCheckFn, GuardrailResult } from '../types';

export type SecretKeysConfig = {
	threshold: 'strict' | 'balanced' | 'permissive';
	customRegex?: string[];
};

// Vendor prefixes stay detected even with a file suffix. Generic prefixes
// remain allowlisted so filenames like api-client.ts are not flagged.
const VENDOR_KEY_PREFIXES = [
	'sk-',
	'sk_',
	'pk_',
	'pk-',
	'ghp_',
	'AKIA',
	'xox',
	'SG.',
	'hf_',
	// Shopify: Admin API, custom app, private app tokens and app shared secrets
	'shpat_',
	'shpca_',
	'shppa_',
	'shpss_',
	// DigitalOcean: personal access, OAuth and refresh tokens
	'dop_v1_',
	'doo_v1_',
	'dor_v1_',
	// Supabase personal access tokens
	'sbp_',
	// Shippo live and test API tokens
	'shippo_live_',
	'shippo_test_',
	// GitLab personal access, deploy and runner tokens
	'glpat-',
	'gldt-',
	'glrt-',
	// Sentry user auth tokens
	'sntryu_',
	// Perplexity API keys
	'pplx-',
	// Heroku API keys
	'HRKU-',
	// Pulumi access tokens
	'pul-',
	// HubSpot private app tokens
	'pat-na1-',
	'pat-eu1-',
];
const GENERIC_KEY_PREFIXES = ['key-', 'api-', 'apikey-', 'token-', 'secret-', 'SHA:', 'Bearer '];
const COMMON_KEY_PREFIXES = [...VENDOR_KEY_PREFIXES, ...GENERIC_KEY_PREFIXES];

/**
 * File extensions to ignore when strict_mode is False.
 */
const ALLOWED_EXTENSIONS = [
	'.py',
	'.js',
	'.html',
	'.css',
	'.json',
	'.md',
	'.txt',
	'.csv',
	'.xml',
	'.yaml',
	'.yml',
	'.ini',
	'.conf',
	'.config',
	'.log',
	'.sql',
	'.sh',
	'.bat',
	'.dll',
	'.so',
	'.dylib',
	'.jar',
	'.war',
	'.php',
	'.rb',
	'.go',
	'.rs',
	'.ts',
	'.jsx',
	'.vue',
	'.cpp',
	'.c',
	'.h',
	'.cs',
	'.fs',
	'.vb',
	'.doc',
	'.docx',
	'.xls',
	'.xlsx',
	'.ppt',
	'.pptx',
	'.pdf',
	'.jpg',
	'.jpeg',
	'.png',
];

/**
 * Configuration presets for different sensitivity levels.
 */
const CONFIGS: Record<
	string,
	{
		min_length: number;
		min_entropy: number;
		min_diversity: number;
		strict_mode: boolean;
	}
> = {
	strict: {
		min_length: 10,
		min_entropy: 3.0, // Lowered from 3.5 to be more reasonable
		min_diversity: 2,
		strict_mode: true,
	},
	balanced: {
		min_length: 10, // Lowered to catch more common keys
		min_entropy: 3.8,
		min_diversity: 3,
		strict_mode: false,
	},
	permissive: {
		min_length: 30,
		min_entropy: 4.0,
		min_diversity: 2, // Lowered from 3 to be more reasonable
		strict_mode: false,
	},
};

/**
 * Calculate the Shannon entropy of a string.
 */
function entropy(s: string): number {
	if (s.length === 0) return 0;

	const counts: Record<string, number> = {};
	for (const c of s) {
		counts[c] = (counts[c] || 0) + 1;
	}

	let entropy = 0;
	for (const count of Object.values(counts)) {
		const probability = count / s.length;
		entropy -= probability * Math.log2(probability);
	}

	return entropy;
}

/**
 * Count the number of character types present in a string.
 */
function charDiversity(s: string): number {
	return [
		s
			.split('')
			.some((c) => c === c.toLowerCase() && c !== c.toUpperCase()), // lowercase
		s
			.split('')
			.some((c) => c === c.toUpperCase() && c !== c.toLowerCase()), // uppercase
		s
			.split('')
			.some((c) => /\d/.test(c)), // digits
		s
			.split('')
			.some((c) => !/\w/.test(c)), // special characters
	].filter(Boolean).length;
}

/**
 * Check if text contains allowed URL or file extension patterns.
 */
function containsAllowedPattern(text: string): boolean {
	// Check if it's a URL pattern
	const urlPattern = /^https?:\/\/[a-zA-Z0-9.-]+\/?[a-zA-Z0-9./_-]*$/i;
	if (urlPattern.test(text)) {
		// If it's a URL, check if it contains any secret patterns
		// If it contains secrets, don't allow it
		if (COMMON_KEY_PREFIXES.some((prefix) => text.includes(prefix))) {
			return false;
		}
		return true;
	}

	// Regex for allowed file extensions - must end with the extension
	// eslint-disable-next-line n8n-local-rules/no-dynamic-regexp -- static pattern
	const extPattern = new RegExp(
		`^[^\\s]*(${ALLOWED_EXTENSIONS.map((ext) => ext.replace('.', '\\.')).join('|')})$`,
		'i',
	);
	if (!extPattern.test(text)) {
		return false;
	}
	if (VENDOR_KEY_PREFIXES.some((prefix) => text.startsWith(prefix))) {
		return false;
	}
	return true;
}

/**
 * Check if a string is a secret key using the specified criteria.
 */
function isSecretCandidate(
	s: string,
	cfg: (typeof CONFIGS)[keyof typeof CONFIGS],
	customRegex?: string[],
): boolean {
	// Check custom patterns first if provided
	if (customRegex) {
		for (const pattern of customRegex) {
			try {
				if (safeRegex.test(pattern, s)) {
					return true;
				}
			} catch {
				// Invalid regex pattern, skip
				continue;
			}
		}
	}

	if (!cfg.strict_mode && containsAllowedPattern(s)) {
		return false;
	}

	const longEnough = s.length >= cfg.min_length;
	const diverse = charDiversity(s) >= cfg.min_diversity;

	// Check common prefixes first - these should always be detected
	if (COMMON_KEY_PREFIXES.some((prefix) => s.startsWith(prefix))) {
		return true;
	}

	// For other candidates, check length and diversity
	if (!(longEnough && diverse)) {
		return false;
	}

	return entropy(s) >= cfg.min_entropy;
}

/**
 * Detect potential secret keys in text.
 */
function detectSecretKeys(
	text: string,
	cfg: (typeof CONFIGS)[keyof typeof CONFIGS],
	config: SecretKeysConfig,
): GuardrailResult {
	const words = text.split(/\s+/).map((w) => w.replace(/[*#]/g, ''));
	const secrets = words.filter((w) => isSecretCandidate(w, cfg, config.customRegex));

	return {
		guardrailName: 'secretKeys',
		tripwireTriggered: secrets.length > 0,
		info: {
			maskEntities: { SECRET: secrets },
			detectedSecrets: secrets,
		},
	};
}

/**
 * Async guardrail function for secret key and credential detection.
 *
 * Scans the input for likely secrets or credentials (e.g., API keys, tokens)
 * using entropy, diversity, and pattern rules.
 *
 * @param data Input text to scan.
 * @param config Configuration for secret detection.
 * @returns GuardrailResult indicating if secrets were detected, with findings in info.
 */
export const secretKeysCheck = (data: string, config: SecretKeysConfig): GuardrailResult => {
	const cfg = CONFIGS[config.threshold];
	return detectSecretKeys(data, cfg, config);
};

export const createSecretKeysCheckFn: CreateCheckFn<SecretKeysConfig> =
	(config) => (input: string) =>
		secretKeysCheck(input, config);
