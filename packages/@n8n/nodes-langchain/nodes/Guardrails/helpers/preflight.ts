import { replaceEntities } from './mask';
import type { GuardrailResult } from '../actions/types';

export function applyPreflightModifications(
	data: string,
	preflightResults: GuardrailResult[],
): string {
	if (preflightResults.length === 0) {
		return data;
	}

	// Get PII mappings from preflight results for individual text processing
	// A null prototype keeps a literal `__proto__` match from hitting the inherited setter
	const piiMappings: Record<string, string> = Object.create(null);
	for (const result of preflightResults) {
		if (result.info?.maskEntities) {
			const detected = result.info.maskEntities;
			for (const [entityType, entities] of Object.entries(detected)) {
				for (const entity of entities) {
					// Map original PII to masked token
					piiMappings[entity] = `<${entityType}>`;
				}
			}
		}
	}

	if (Object.keys(piiMappings).length === 0) {
		return data;
	}

	const maskText = (text: string): string => {
		if (typeof text !== 'string') {
			return text;
		}

		// Longer matches take precedence over shorter ones, so a shorter match cannot leave a
		// partial of a longer one behind. Matching is literal, so special characters are safe.
		return replaceEntities(text, piiMappings);
	};
	return maskText(data);
}
