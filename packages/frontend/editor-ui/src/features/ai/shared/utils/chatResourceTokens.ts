import type { IconName } from '@n8n/design-system';
import { parseChatResourceHref } from '@n8n/utils/chat-tokens';
import { camelCase } from 'change-case';

/** The icons of the resource kinds that a chat token can point to. */
const CHAT_TOKEN_ICONS: Record<string, IconName> = {
	workflow: 'workflow',
	agent: 'robot',
	node: 'box',
	group: 'group',
	'gateway-action': 'wallet',
};

/** The icon of an inline chat token, from the resource kind in its target. */
export function chatResourceTokenIcon(href: string): IconName | undefined {
	const target = parseChatResourceHref(href);
	return target ? CHAT_TOKEN_ICONS[target.kind] : undefined;
}

/** The Gateway credits action that a token points to. The MCP registry builds the node type name from the slug. */
export function gatewayActionTarget(
	href: string,
): { slug: string; nodeTypeName: string } | undefined {
	const target = parseChatResourceHref(href);
	if (target?.kind !== 'gateway-action' || target.ids.length !== 1) return undefined;
	const [slug] = target.ids;
	return { slug, nodeTypeName: `@n8n/mcp-registry.${camelCase(slug)}` };
}
