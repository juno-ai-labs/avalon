import { IdentityTile } from '@rally/ui/components/identity-tile';
import { ConnectorMark } from '@rally/ui/components/primitives';
import { WORKSTREAM_ICON_COMPONENTS } from '@rally/ui/components/workstream-glyph';
import { markColors } from '@rally/ui/lib/project-palette';
import { IconUsers } from '@tabler/icons-react';
import { ArrowUp } from 'lucide-react';
import { useState } from 'react';

import { categoriesInUse } from '../../../../../packages/skills/marketplace-skills/categories';
import { TEMPLATE_CONNECTORS, TEMPLATE_GROUP_LABEL } from '../../../../../packages/skills/marketplace-skills/connectors';
import { CANVAS_TEMPLATES, type CanvasTemplate } from '../lib/canvas-templates';

/** The categories that have a template: the only ones a row offers. */
const CATEGORIES = categoriesInUse(CANVAS_TEMPLATES);

type CategoryTag = (typeof CATEGORIES)[number]['tag'];
type TemplateGroup = 'popular' | CategoryTag;

/**
 * The first template of each category, in category order. Popular is what an
 * empty Canvas opens on, and no single category suits everyone who opens one:
 * one from each means the first view covers every part of life the catalog does.
 */
const POPULAR: readonly CanvasTemplate[] = CATEGORIES.flatMap(({ tag }) =>
  CANVAS_TEMPLATES.find((template) => template.tags.includes(tag)) ?? []);

const CATEGORY_LABELS = new Map<string, string>(CATEGORIES.map(({ tag, label }) => [tag, label]));
const CONNECTORS = new Map<string, (typeof TEMPLATE_CONNECTORS)[number]>(TEMPLATE_CONNECTORS.map((connector) => [connector.id, connector]));

/**
 * What a card says of its template in small marks, as the public marketplace
 * says in chips: the company mark of each connector it works best with, then
 * two people when it is made for more than one. Each mark carries its meaning
 * as a tooltip and in the card's accessible name; nothing when there is none.
 */
function CanvasTemplateMarks({ template }: { template: CanvasTemplate }): React.JSX.Element | null {
  const connectors = template.connectors.flatMap((id) => CONNECTORS.get(id) ?? []);
  if (connectors.length === 0 && !template.group) return null;
  return <span className="canvas-template-marks">
    {connectors.map(({ id, name, mark }) => <span aria-label={`Works with ${name}`} key={id} role="img" title={`Works with ${name}`}><ConnectorMark mark={mark} /></span>)}
    {template.group && <span aria-label={TEMPLATE_GROUP_LABEL} role="img" title={TEMPLATE_GROUP_LABEL}><IconUsers aria-hidden="true" size={14} stroke={1.8} /></span>}
  </span>;
}

/** A template's own icon and hue, as its front matter names them, drawn the way a Canvas mark is. */
export function CanvasTemplateMark({ template, size = 24 }: { template: CanvasTemplate; size?: number }): React.JSX.Element {
  const { ink, tint } = markColors(template.color);
  return <IdentityTile icon={WORKSTREAM_ICON_COMPONENTS[template.icon]} ink={ink} shape="sheet" size={size} tint={tint} />;
}

/**
 * One template as a card that starts it: its mark, name and description, and
 * either the composer's Send arrow (the Marketplace page) or, compact, its
 * category (under an empty Canvas's composer). Under those, its marks: the
 * connectors it works best with and whether it is made for more than one person. One card so a change to how a
 * template is drawn lands in both places.
 */
export function CanvasTemplateCard({ category, compact = false, disabled = false, onStart, template }: {
  category?: string | undefined;
  compact?: boolean;
  disabled?: boolean;
  onStart: (prompt: string) => void;
  template: CanvasTemplate;
}): React.JSX.Element {
  return <button className={compact ? 'dashboard-card canvas-template-card is-compact' : 'dashboard-card canvas-template-card'} disabled={disabled} onClick={() => onStart(template.prompt)} type="button">
    <span className="canvas-template-title"><CanvasTemplateMark size={compact ? 22 : 24} template={template} />{template.name}</span>
    {!compact && <span aria-hidden="true" className="canvas-template-send"><ArrowUp size={15} /></span>}
    <span className="canvas-template-description">{template.description}</span>
    {(category !== undefined || template.connectors.length > 0 || template.group) && <span className="canvas-template-footer">
      {category && <span className="canvas-template-category">{category}</span>}
      <CanvasTemplateMarks template={template} />
    </span>}
  </button>;
}

/**
 * The Marketplace page's catalog: one category at a time, starting on the
 * first, and a card per template. Desktop's Canvases page and the mobile
 * host's create flow both draw it, each with its own heading around it.
 */
export function CanvasMarketplace({ disabled = false, onStart }: { disabled?: boolean; onStart: (prompt: string) => void }): React.JSX.Element {
  const [category, setCategory] = useState<CategoryTag | undefined>(CATEGORIES[0]?.tag);
  const templates = CANVAS_TEMPLATES.filter((template) => category !== undefined && template.tags.includes(category));
  return <section aria-label="Canvas templates" className="canvas-marketplace">
    <div aria-label="Template category" className="sidekick-filters canvas-template-categories" role="group">
      {CATEGORIES.map(({ tag, label }) => <button aria-pressed={category === tag} key={tag} onClick={() => setCategory(tag)} type="button">{label}</button>)}
    </div>
    <ul className="dashboard-grid">
      {templates.map((template) => <li key={template.name}>
        <CanvasTemplateCard disabled={disabled} onStart={onStart} template={template} />
      </li>)}
    </ul>
  </section>;
}

/**
 * The Marketplace's templates under an empty Canvas's composer: every group
 * named in one row, Popular first, and a card per template. Picking one hands
 * its prompt to `onStart`, which sends it as the Chat's first message exactly
 * as typed text would be sent.
 */
export function CanvasTemplateStarters({ disabled, onStart }: {
  disabled: boolean;
  onStart: (prompt: string) => void;
}): React.JSX.Element {
  const [group, setGroup] = useState<TemplateGroup>('popular');
  const templates = group === 'popular' ? POPULAR : CANVAS_TEMPLATES.filter((template) => template.tags.includes(group));
  const groups: ReadonlyArray<readonly [TemplateGroup, string]> = [
    ['popular', 'Popular'],
    ...CATEGORIES.map(({ tag, label }) => [tag, label] as const),
  ];
  return <section aria-label="Start from a template" className="canvas-starters">
    <div aria-label="Template group" className="canvas-starters-groups" role="group">
      {groups.map(([value, label]) => <button aria-pressed={group === value} key={value} onClick={() => setGroup(value)} type="button">{label}</button>)}
    </div>
    <ul className="canvas-starters-cards">
      {templates.map((template) => <li key={template.name}>
        <CanvasTemplateCard
          category={group === 'popular' ? CATEGORY_LABELS.get(template.tags[0] ?? '') : undefined}
          compact
          disabled={disabled}
          onStart={onStart}
          template={template}
        />
      </li>)}
    </ul>
  </section>;
}
