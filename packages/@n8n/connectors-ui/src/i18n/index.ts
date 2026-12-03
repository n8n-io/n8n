import { en } from './en';

export type MessageKey = keyof typeof en;
export type MessageParams = Record<string, string | number>;

/** Returns the UI text for `key`. `{name}` placeholders take their values from `params`. */
export function t(key: MessageKey, params?: MessageParams): string {
	const message: string = en[key];
	if (!params) return message;
	return message.replace(/\{(\w+)\}/g, (match, name: string) =>
		name in params ? String(params[name]) : match,
	);
}
