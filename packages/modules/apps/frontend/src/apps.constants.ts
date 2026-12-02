import type { AppTemplateSummary, ListAppsQueryDto } from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';

export const APPS_LIST_VIEW = 'AppsListView';
export const PROJECT_APPS = 'ProjectApps';
export const APP_DETAIL_VIEW = 'AppDetailView';

export type AppViewTab = 'preview' | 'configure';

export const APPS_PAGE_SIZE = 50;

export type AppsSortBy = ListAppsQueryDto['sortBy'];

export const APPS_SORT_MAP = {
	lastUpdated: 'updatedAt:desc',
	lastCreated: 'createdAt:desc',
	nameAsc: 'name:asc',
	nameDesc: 'name:desc',
} as const satisfies Record<string, AppsSortBy>;

export type AppTemplateCategory = AppTemplateSummary['category'];

/** The order of the categories in the template gallery. */
export const APP_TEMPLATE_CATEGORIES = [
	'approvals',
	'intake',
	'support',
	'operations',
] as const satisfies readonly AppTemplateCategory[];

export const APP_TEMPLATE_CATEGORY_ICONS: Record<AppTemplateCategory, IconName> = {
	approvals: 'clipboard-check',
	intake: 'inbox',
	support: 'life-buoy',
	operations: 'list-checks',
};
