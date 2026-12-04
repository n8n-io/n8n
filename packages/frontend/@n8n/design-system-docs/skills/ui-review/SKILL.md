---
name: ui-review
description: >
  Design review to ensure coherent interfaces. Use when reviewing code that contains .vue|scss|css changes. Triggers when working on UI components or during code review. Returns ranked report.
---

## UI Design

This skill runs a cross-discipline UI review. It ranks changes against a set of references, as well as design system documentation.

## Scoring

- **0-25**: Likely false positive
- **26-50**: Minor nitpick not explicitly against rules
- **50-79**: Low confidence or low impact issue
- **80-89**: Issue that breaks rules
- **90-100**: Clear rules or documentation violation

## Workflow

1. **Get scope**: Focus on UI changes only. Narrow to `.vue|scss|css` files. If requested, fix to commit point (`git diff <fixed-point>...HEAD`).
2. **References**: Load each reference `*.md` from `/references` (relative to this skill) to establish the souce of truth. From each take the rules and common fixes.
3. **Documentation**: use `design-system` skill to load documentation for any `design-system` components found in scope.
4. **Review**: Review the code using the references above
5. **Report**: Collect findings, rating each issues from 0-100 using the scoring system.

## Output

Finally, output a report for each high-confidence issue. Include:

- Clear description and confidence score
- File path and line number
- Concrete fix suggestion

**Only report issues with confidence ≥ 80**

Group issues by severity (Critical: 90-100, Important: 80-89).
