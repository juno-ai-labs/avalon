import type { CanvasSidebarRow } from '@rally/contracts';
import { CANVAS_FILTERS, ELSEWHERE_CANVAS_FACTS, canvasFilterFacts, isReactiveCanvas, matchesCanvasFilter, type CanvasFilter } from '@rally/contracts/canvas-filters';
import { IconBolt, IconDatabase, IconHexagon } from '@tabler/icons-react';
import { SidekickStack } from '@rally/ui/components/sidekick-stack';
import { ChevronLeft, Plus, Store } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { canvasMark } from '../components/canvas-mark';
import { OrganizationCardBadge, sharedFromLabel, useOpenOtherOrganizationCanvas } from '../components/other-organization-canvas';
import { CanvasMarketplace } from '../components/canvas-template-picker';
import { CanvasSharingStatus } from '../components/canvas-sharing-status';
import { AvatarStack, Button, EmptyState, TitleSkeleton } from '../components/primitives';
import { PushedListPending } from '../components/pushed-list-pending';
import { RelativeTime } from '../components/relative-time';
import { SidebarSearch } from '../components/sidebar-search';
import { canvasNaming, canvasRoute, othersPresent, useCanvasList, useCanvasNameSources, useCreateCanvas } from '../lib/canvases';
import { useCollaborationSession, useShellCapabilities } from '../lib/collaboration-session';
import { useDocumentTitle } from '../lib/document-title';
import { formatSidebarActivityTime } from '../lib/format';
import { useOtherOrganizationCanvases, type OtherOrganizationCanvas } from '../lib/shared-canvases';

/** A card: one of this Organization's Canvases, or one shared from another. */
type HomeCard = { kind: 'own'; row: CanvasSidebarRow } | { kind: 'shared'; item: OtherOrganizationCanvas };

function cardDate(card: HomeCard): string {
  return card.kind === 'own' ? card.row.updatedAt : card.item.canvas.updatedAt;
}

function cardTitle(card: HomeCard): string {
  return card.kind === 'own' ? card.row.title : card.item.canvas.title;
}

/**
 * `/canvases`: every Canvas this person can open, the list the workspace
 * socket keeps (`workspace_canvas_list`), laid out as the Sidekicks library is,
 * with the Canvases shared with them in their other Organizations among them
 * (`workspace_shared_canvases`, `docs/canvas-share-federation.md`).
 * Canvases stay in activity order; Live and Data match their card badges.
 * A member with no Canvases lands on the Marketplace, since a template is the
 * quickest way to a first one.
 */
export function CanvasesHomeScreen(): React.JSX.Element {
  const { api, session } = useCollaborationSession();
  const { guest } = useShellCapabilities();
  const currentUserId = session?.user.id;
  const rows = useCanvasList();
  const elsewhere = useOtherOrganizationCanvases();
  const openElsewhere = useOpenOtherOrganizationCanvas();
  const [marketplaceOpen, setMarketplaceOpen] = useState(false);
  const { membersById } = useCanvasNameSources(api);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CanvasFilter>('all');
  const create = useCreateCanvas();
  const needle = search.trim().toLocaleLowerCase();
  // This Organization's list is already in activity order; another's Canvas goes in by date.
  const cards: HomeCard[] = rows === undefined ? [] : elsewhere.length === 0 ? rows.map((row) => ({ kind: 'own', row }))
    : [...rows.map((row): HomeCard => ({ kind: 'own', row })), ...elsewhere.map((item): HomeCard => ({ kind: 'shared', item }))]
      .sort((a, b) => cardDate(b).localeCompare(cardDate(a)));
  const hasCanvases = cards.length > 0;
  // Only once this Organization's list has arrived, so its own Canvases never
  // flash the Marketplace. Canvases shared from other Organizations come later
  // and may never come, so they are not waited for: if they land, the list
  // replaces the Marketplace. Archiving the last Canvas lands here too.
  const firstRun = rows !== undefined && !hasCanvases;
  const showMarketplace = !guest && (marketplaceOpen || firstRun);
  useDocumentTitle(showMarketplace ? 'Marketplace' : 'Canvases');
  const shown = cards.filter((card) => matchesCanvasFilter(card.kind === 'own' ? canvasFilterFacts(card.row, currentUserId) : ELSEWHERE_CANVAS_FACTS, filter)
    && (needle === '' || cardTitle(card).toLocaleLowerCase().includes(needle)));
  const sharedCard = ({ canvas, organization }: OtherOrganizationCanvas): React.JSX.Element => {
    const key = `${organization.region}:${organization.id}:${canvas.id}`;
    const { icon: Icon, ink, tint } = canvasMark(canvas.id, canvas.appearance);
    return <li className="dashboard-card" key={key}>
      <div aria-hidden="true" className="dashboard-card-preview" style={{ background: tint }}>
        <Icon aria-hidden="true" color={ink} size={44} />
        <span className="canvas-card-indicators"><OrganizationCardBadge id={`canvas-organization-${key}`} organization={organization} /></span>
      </div>
      <div className="canvas-card-body">
        {/* It opens in its own Organization, so it is a button that switches first. */}
        <h3><button aria-describedby={`canvas-organization-${key}`} className="dashboard-card-link" onClick={() => openElsewhere({ canvas, organization })} type="button">{canvas.title || 'Untitled canvas'}</button></h3>
        <small><span className="canvas-sharing-status">{sharedFromLabel(organization)}</span><RelativeTime format={formatSidebarActivityTime} value={canvas.updatedAt} /></small>
      </div>
    </li>;
  };
  const row = (canvas: CanvasSidebarRow): React.JSX.Element => {
    const present = othersPresent(canvas, currentUserId).flatMap((userId) => {
      const member = membersById.get(userId);
      return member ? [member] : [];
    });
    // A server older than attaching sends none.
    const attachedSidekicks = canvas.sidekicks ?? [];
    const reactive = isReactiveCanvas(canvas);
    const { icon: Icon, ink, tint } = canvasMark(canvas.id, canvas.appearance);
    return <li className="dashboard-card" key={canvas.id}>
      <div aria-hidden="true" className="dashboard-card-preview" style={{ background: tint }}>
        <Icon aria-hidden="true" color={ink} size={44} />
        {present.length > 0 && <span className="canvas-card-presence"><AvatarStack currentUserId={currentUserId} members={present} nameTooltip={false} presentUserIds={canvas.presentUserIds} showTooltip={false} /></span>}
        <span className="canvas-card-indicators">
          {reactive && <span className="canvas-card-badge" id={`canvas-reactive-${canvas.id}`}><IconBolt aria-hidden="true" size={16} stroke={1.9} />Reactive</span>}
          {canvas.hasStoredData && <span className="canvas-card-badge" id={`canvas-data-${canvas.id}`}><IconDatabase aria-hidden="true" size={16} stroke={1.9} />Data backed</span>}
          {attachedSidekicks.length > 0 && <Link className="canvas-card-badge canvas-card-sidekicks" tabIndex={-1} to={canvasRoute(canvas.id)}>
            <IconHexagon aria-hidden="true" size={16} stroke={1.9} />
            <SidekickStack id={`canvas-sidekicks-${canvas.id}`} sidekicks={attachedSidekicks} />
          </Link>}
        </span>
      </div>
      <div className="canvas-card-body">
        <h3><Link aria-describedby={[reactive ? `canvas-reactive-${canvas.id}` : null, canvas.hasStoredData ? `canvas-data-${canvas.id}` : null,
          attachedSidekicks.length > 0 ? `canvas-sidekicks-${canvas.id}` : null].filter(Boolean).join(' ') || undefined} className="dashboard-card-link" to={canvasRoute(canvas.id)}>{canvasNaming(canvas) ? <TitleSkeleton /> : canvas.title}</Link></h3>
        <small><CanvasSharingStatus canvas={canvas} currentUserId={currentUserId} /><RelativeTime format={formatSidebarActivityTime} value={canvas.updatedAt} /></small>
      </div>
    </li>;
  };
  // A guest makes no Canvas (`canvas_create_member_required`), so is offered none.
  const newCanvas = guest ? null : <Button className="button-primary canvases-home-new" onClick={() => create()}>
    <Plus aria-hidden="true" size={16} />New Canvas
  </Button>;
  // The Marketplace is a place, not a filter of this person's Canvases, so it
  // is opened from the header and replaces the page rather than adding a
  // second row of pills under the filters.
  return <main className="sidekicks-library dashboard-home">
    {showMarketplace ? <header className="sidekicks-library-heading canvases-home-heading window-drag">
      <div className="canvases-home-title">
        {/* With no Canvases there is no list to go back to. */}
        {!firstRun && <button className="canvases-home-back window-no-drag" onClick={() => setMarketplaceOpen(false)} type="button"><ChevronLeft aria-hidden="true" size={16} />Canvases</button>}
        <h1>Marketplace</h1><p>Templates to start a Canvas from. Pick one and Rally builds it with you.</p>
      </div>
      <div className="sidekicks-library-actions window-no-drag">{newCanvas}</div>
    </header> : <header className="sidekicks-library-heading canvases-home-heading window-drag">
      <div className="canvases-home-title is-collapsible"><h1>Canvases</h1><p>Reactive pages your team and Rally build together.</p></div>
      <div className="sidekicks-library-actions window-no-drag">
        {!guest && <Button className="button-secondary" onClick={() => setMarketplaceOpen(true)}><Store aria-hidden="true" size={16} />Marketplace</Button>}
        {newCanvas}
      </div>
    </header>}
    {hasCanvases && !showMarketplace && <div className="sidekicks-library-controls">
      <SidebarSearch aria-label="Search Canvases" mode="input" onChange={(event) => setSearch(event.target.value)} placeholder="Search Canvases" value={search} />
    </div>}
    {hasCanvases && !showMarketplace && <div aria-label="Canvas filter" className="sidekick-filters canvas-dashboard-filters" role="group">
      {CANVAS_FILTERS.map(([value, label]) => <button aria-pressed={filter === value} key={value} onClick={() => setFilter(value)} type="button">{label}</button>)}
    </div>}
    {showMarketplace ? <CanvasMarketplace onStart={create} />
      : rows === undefined ? <PushedListPending label="Loading Canvases…" noun="Canvases" />
      : cards.length === 0 ? <EmptyState description="A Canvas someone shares with you appears here." title="No Canvases yet" />
        : <section aria-labelledby="canvases-recent-title" className="canvases-home-group">
          <div className="sidekick-results-heading"><h2 id="canvases-recent-title">{needle ? 'Search results' : 'Recent'}</h2><span>{`${shown.length} ${shown.length === 1 ? 'Canvas' : 'Canvases'}`}</span></div>
          {shown.length === 0
            ? <EmptyState description="Try a different search or filter." title="No matching Canvases" />
            : <ul className="dashboard-grid">{shown.map((card) => card.kind === 'own' ? row(card.row) : sharedCard(card.item))}</ul>}
        </section>}
  </main>;
}
