/**
 * The Marketplace's categories: the one set of tags a template may carry, in
 * the order every row of them is drawn.
 *
 * Each names a part of a person's life, not a job or a kind of artifact: a
 * person is a parent, a renter and a traveler at once, and looks for "Food" or
 * "Travel" before they look for a role. What a template does for them is its
 * own name and description. Everything built for a job sits under Work.
 */
export const CANVAS_TEMPLATE_CATEGORIES = [
  { tag: 'family', label: 'Family' },
  { tag: 'home', label: 'Home' },
  { tag: 'food', label: 'Food' },
  { tag: 'money', label: 'Money' },
  { tag: 'shopping', label: 'Shopping' },
  { tag: 'travel', label: 'Travel' },
  { tag: 'health', label: 'Health' },
  { tag: 'learning', label: 'Learning' },
  { tag: 'fun', label: 'Fun' },
  { tag: 'work', label: 'Work' },
] as const;

export type CanvasTemplateCategory = (typeof CANVAS_TEMPLATE_CATEGORIES)[number];

/**
 * The categories that have a template, in category order. Every surface draws
 * these and not the whole set, so a category shows up when its first template
 * is added and an empty one is never offered.
 */
export const categoriesInUse = (templates: ReadonlyArray<{ readonly tags: readonly string[] }>): CanvasTemplateCategory[] =>
  CANVAS_TEMPLATE_CATEGORIES.filter(({ tag }) => templates.some(({ tags }) => tags.includes(tag)));
