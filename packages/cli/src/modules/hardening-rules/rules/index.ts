import type { Constructable } from '@n8n/di';

import type { IHardeningStartupRule } from '../hardening-rule.types';
import { GitNodeRule } from './git-node.rule';

/**
 * The rules that run once at startup, in this order. To add a rule, add its class here.
 * A rule id must be unique and stable: a changed rule gets a new id, so it runs once more.
 */
export const startupRules: Array<Constructable<IHardeningStartupRule>> = [GitNodeRule];
