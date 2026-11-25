export const radii = [
  { name: 'Default', token: '', value: '8px' },
  { name: '4X Extra Small', token: '4xs', value: '2px' },
  { name: '3X Extra Small', token: '3xs', value: '4px' },
  { name: '2X Extra Small', token: '2xs', value: '6px' },
  { name: 'Extra Small', token: 'xs', value: '8px' },
  { name: 'Small', token: 'sm', value: '12px' },
  { name: 'Medium', token: 'md', value: '14px' },
  { name: 'Large', token: 'lg', value: '16px' },
  { name: 'Extra Large', token: 'xl', value: '18px' },
  { name: '2X Extra Large', token: '2xl', value: '20px' },
  { name: 'Full', token: 'full', value: '9999px' },
];

export const shadows = [
  { name: 'Outline', token: '--shadow--outline' },
  { name: '2X Extra Small', token: '--shadow--2xs' },
  { name: 'Extra Small', token: '--shadow--xs' },
  { name: 'Small', token: '--shadow--sm' },
  { name: 'Medium', token: '--shadow--md' },
  { name: 'Extra Large', token: '--shadow--xl' },
];

export const steps = ["2xl", "xl", "lg", "md", "sm", "xs", "2xs", "3xs", "4xs"] as const;

export const weights = ["regular", "medium", "bold"] as const;

export const examples = [
  { name: "Spin", kind: "spinner", mixin: "spin" },
  { name: "Pulse", kind: "skeleton", mixin: "skeleton-pulse" },
  { name: "Shimmer", kind: "shimmer", mixin: "shimmer" },
];

