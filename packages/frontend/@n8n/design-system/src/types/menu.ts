import type { AnchorHTMLAttributes, Component } from 'vue';
import type { RouteLocationRaw, RouterLinkProps } from 'vue-router';

import type { IconColor } from './icon';
import type { IconName } from '../components/N8nIcon/icons';
import type { N8nTooltipProps } from '../components/N8nTooltip/Tooltip.types';

export type IMenuItem = {
	id: string;
	label: string;
	icon?:
		| IconName
		| (string & {})
		| { type: 'icon'; value: IconName | (string & {}); color?: IconColor | (string & {}) }
		| { type: 'emoji'; value: string; color?: IconColor | (string & {}) };
	secondaryIcon?: {
		name: IconName;
		size?: 'xsmall' | 'small' | 'medium' | 'large';
		tooltip?: N8nTooltipProps;
	};
	customIconSize?: 'medium' | 'small';
	available?: boolean;
	position?: 'top' | 'bottom';

	/** Use this for external links */
	link?: ILinkMenuItemProperties;
	/** Use this for defining a vue-router target */
	route?: RouterLinkProps;
	/**
	 * If given, item will be activated on these route names. Note that if
	 * route is provided, it will be highlighted automatically
	 */
	activateOnRouteNames?: string[];
	activateOnRoutePaths?: string[];
	children?: IMenuElement[];
	isLoading?: boolean;
	disabled?: boolean;
	disabledReason?: string;
	notification?: boolean;
	size?: 'medium' | 'small';
	preview?: boolean;
	new?: boolean;
	creditsTag?: string;
	/** Badge color of `creditsTag`. Defaults to `success`. */
	creditsTagVariant?: 'success' | 'warning' | 'danger';
};

export interface ICustomMenuItem {
	id: string;
	component: Component;
	props?: Record<string, unknown>;
	available?: boolean;
	position?: 'top' | 'bottom';
}

export type IMenuElement = IMenuItem | ICustomMenuItem;

export const isCustomMenuItem = (e: IMenuElement): e is ICustomMenuItem => 'component' in e;

export type IRouteMenuItemProperties = {
	route: RouteLocationRaw;
};

export type ILinkMenuItemProperties = {
	href: string;
	target?: AnchorHTMLAttributes['target'];
	rel?: AnchorHTMLAttributes['rel'];
};
