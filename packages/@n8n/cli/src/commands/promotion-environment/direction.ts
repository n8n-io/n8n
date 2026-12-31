import { Args } from '@oclif/core';

import type { PromotionDirection } from '../../client';

const DIRECTIONS: readonly PromotionDirection[] = ['apply', 'promote'];

/** Positional argument for the commands that address one direction. */
export const directionArg = Args.string({
	description: 'Use promote for changes to Git or apply for changes to n8n',
	options: [...DIRECTIONS],
	required: true,
});

/** oclif rejects any other value, so this only narrows the parsed string. */
export function toDirection(value: string): PromotionDirection {
	const direction = DIRECTIONS.find((candidate) => candidate === value);
	if (!direction) throw new Error(`Expected "apply" or "promote", got "${value}"`);
	return direction;
}
