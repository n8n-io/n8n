```
Copy this file next to the template and call it `component-<component-name-kebap-case>.md`.

This component specification describes the public API of a component intended to be added to the component library of our design system. This should be kept up to date with the component.
```

# Component name
_Short description of the component goes here_

## Why?
_Explain what this component does and why we need it_

## Interface
_Show the props/event/slots for this component. Add comment explaining reason why for each one. Include @default if optional. Optionally add a tree diagram showing the components structure._

```typescript
interface ComponentProps {
  /** Use specific types over generics where possible */
  modelValue: Value;
  /** Variant types are better than booleans. @default 'default' */
  variant:'default' | 'secondary';
  /** Comment when a prop is optional because it be replaced by a slot */
  label?:string;  
}

interface ComponentEvents {  
  'update:modelValue': [value: Value];  
}

interface TabsSlots {
  default?: () => unknown;
}
```

### Structure
_Define the component strucutre, including any other compontents used in it's markup. Prefer tree diagrams. This helps define the components construction_

```
Component
├── N8nSpinner: loading 
├── Empty (when items is empty)
└── N8nScrollArea: Group
    └── List
        ├── N8nText: Heading
        ├── ComponentRow
        │   ├── label, detail, actions                
        └── N8nButton: load-more 
```


## Behaviour
_List statements of what the component should do. Use Given-When-Then structure (e.g Given the dropdown is open, whe the user presses Escape, then it closes and the trigger gets focus). This will inform the test cases._

## Usage
_List any specific usage scenarios. These will inform our design pattern documentation_

```vue
<Component  size="medium" label="Subscribe to newsletter" />
```

## Notes
_List any open questions, no-gos, and references to libraries e.g Reka UI_
