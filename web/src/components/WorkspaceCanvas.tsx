import { CharacterConsultation } from './CharacterConsultation';
import { consultationPreservesPaneOrder, consultationWorkspacePreview, finishCharacterConsultation, useCharacterConsultation } from '../characterConsultation';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store';
import { useDrag } from './useDrag';
import { EditorPane } from '../panes/EditorPane';
import { AgentPane } from '../panes/AgentPane';
import { EventsPane } from '../panes/EventsPane';
import { ReviewPane } from '../panes/ReviewPane';
import { CanonPane } from '../panes/CanonPane';
import { CharactersPane } from '../panes/CharactersPane';
import { WorldPane } from '../panes/WorldPane';
import { PlotPane } from '../panes/PlotPane';
import { ScenesPane } from '../panes/ScenesPane';
import { DialoguePane } from '../panes/DialoguePane';
import { ThemesPane } from '../panes/ThemesPane';
import { ReferencesPane } from '../panes/ReferencesPane';
import { GoalsPane } from '../panes/GoalsPane';
import { PremisePane } from '../panes/PremisePane';
import { ThreadsPane } from '../panes/ThreadsPane';
import { ConstraintsPane } from '../panes/ConstraintsPane';
import { ProgressPane } from '../panes/ProgressPane';
import { SourcesPane } from '../panes/SourcesPane';
import { TicketsPane } from '../panes/TicketsPane';
import type { Pane } from '../types';
import * as Icon from './icons';
import { useWritingView } from '../writingView';
import { ToolDrawer, type DrawerMode } from './ToolDrawer';
import { fitWindow, isWorkbenchDocument, recallGutter, type WorkspaceViewport, type TileLayout } from '../workspaceLayout';
import { WorkspaceToolbar } from './WorkspaceToolbar';
import { WorkbenchRail, type WorkbenchTool } from './WorkbenchRail';
import type { SavedDesk } from '../desks';
import { useWorkspaceMotion, type WorkspaceTransition } from '../workspaceMotion';
import { useContextMenu, type ContextAction } from './ContextMenu';
import { ResizeHandles } from './ResizeHandles';
import { closeConversation, useConversationView } from '../conversationView';
import { QuickConversation, type ConversationPlacement } from './QuickConversation';
import { create } from 'zustand';
import { GAP, dropTarget, previewRect, returnTarget, sharesRow, sideBySide, type DockTarget, type DropScene, type Rect } from '../dockLayout';
import { CardPlacementMenu, type PlacementChoice } from './CardPlacementMenu';

/** The landing outline shown while a card is dragged over a dock zone. */
const useDockPreview = create<{ rect: Rect | null }>(() => ({ rect: null }));

function DockPreview() {
  const rect = useDockPreview((s) => s.rect);
  return rect ? createPortal(<div className="dock-preview" aria-hidden="true" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />, document.body) : null;
}

const rectOf = (element: Element): Rect => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };

/** Live rects of the docked cards. Null when docking does not apply (an expanded card, writing focus). */
function readDockScene(excludeId: string): DropScene | null {
  const s = useStore.getState();
  if (s.panes.some((pane) => pane.sizeMode === 'maximized') || useWritingView.getState().focusPaneId) return null;
  const canvas = document.querySelector('.canvas');
  const main = document.querySelector<HTMLElement>('.region-main');
  if (!canvas || !main || main.hidden) return null;
  const docked = s.panes.filter((pane) => pane.id !== excludeId && pane.sizeMode === 'normal' && !pane.floating && !pane.sessionOnly).flatMap((pane) => {
    const element = document.getElementById(`workspace-${pane.id}`);
    if (!element?.getClientRects().length || !canvas.contains(element) || element.closest('.document-tiles')) return [];
    return [{ id: pane.id, region: pane.region, sized: Boolean(pane.size), rect: rectOf(element) }];
  });
  return { docked, main: rectOf(main), canvas: rectOf(canvas), rightEmpty: !docked.some((card) => card.region === 'right') };
}

const PANE_PLACEMENT_LABELS: Partial<Record<PlacementChoice, string>> = { top: 'Full width', bottom: 'Bottom row', fill: 'Expand' };

/**
 * The Workspace Canvas. Panes are views, not agents (§34.3): the same shell
 * hosts a manuscript, a conversation, or an activity log, and any of them can
 * be resized, minimized, maximized or dismissed without touching the draft.
 */

function PaneBody({ pane }: { pane: Pane }) {
  switch (pane.type) {
    case 'editor':
    case 'notes':
    case 'outline':
      return <EditorPane pane={pane} />;
    case 'agent':
      return <AgentPane pane={pane} />;
    case 'events':
      return <EventsPane />;
    case 'review':
      return <ReviewPane />;
    case 'canon':
      return <CanonPane />;
    case 'characters':
      return <CharactersPane pane={pane} />;
    case 'world':
      return <WorldPane pane={pane} />;
    case 'plot':
      return <PlotPane pane={pane} />;
    case 'scenes':
      return <ScenesPane pane={pane} />;
    case 'dialogue':
      return <DialoguePane pane={pane} />;
    case 'themes':
      return <ThemesPane />;
    case 'references':
      return <ReferencesPane />;
    case 'goals':
      return <GoalsPane />;
    case 'premise':
      return <PremisePane />;
    case 'constraints':
      return <ConstraintsPane pane={pane} />;
    case 'threads':
      return <ThreadsPane />;
    case 'progress':
      return <ProgressPane />;
    case 'sources':
      return <SourcesPane />;
    case 'tickets':
      return <TicketsPane />;
    default:
      return <div className="pane-body">Unknown pane type.</div>;
  }
}

function PaneFrame({ pane, tiled, viewport, onFloat, transition, conversation = false }: { pane: Pane; tiled: boolean; viewport: WorkspaceViewport; onFloat: () => void; transition: WorkspaceTransition; conversation?: boolean }) {
  const menu = useContextMenu();
  const focusPaneId = useWritingView((s) => s.focusPaneId);
  const setPaneSize = useStore((s) => s.setPaneSize);
  const closePane = useStore((s) => s.closePane);
  const resizePane = useStore((s) => s.resizePane);
  const doc = useStore((s) => (pane.binding?.type === 'document' ? s.docs[pane.binding.id] : undefined));
  const isManuscript = useStore((s) => pane.type === 'editor' && pane.binding?.type === 'document'
    && s.project?.documents.find((item) => item.id === pane.binding?.id)?.kind === 'manuscript');
  const toolsCollapsed = useWritingView((s) => s.writingToolsCollapsed);
  const minimized = pane.sizeMode === 'minimized';
  const maximized = pane.sizeMode === 'maximized';
  const ref = useRef<HTMLElement>(null);
  const move = (dx: number, dy: number) => {
    if (!ref.current || (!dx && !dy)) return;
    const box = ref.current.getBoundingClientRect();
    const bounds = fitWindow({ x: box.x + dx, y: box.y + dy, width: box.width, height: box.height }, viewport);
    if (minimized) onFloat();
    useStore.getState().floatPane(pane.id, bounds);
  };
  const dropAt = useRef<DockTarget | null>(null);
  const onMoveDrag = useDrag((dx, dy, event) => {
    move(dx, dy);
    const scene = readDockScene(pane.id);
    const box = ref.current?.getBoundingClientRect();
    const target = scene && box ? dropTarget({ x: event.clientX, y: event.clientY }, { width: box.width, height: box.height }, scene) : null;
    dropAt.current = target;
    useDockPreview.setState({ rect: target && scene ? previewRect(target, scene) : null });
  }, (point) => {
    const target = dropAt.current;
    dropAt.current = null;
    useDockPreview.setState({ rect: null });
    if (point && target) useStore.getState().dockPane(pane.id, target);
  });

  // Expand/restore stays usable from the keyboard: Enter or Space on the
  // header toggle behaves like a click, and the control announces its state.
  const toggleMaximized = () => setPaneSize(pane.id, maximized ? 'normal' : 'maximized');
  const toggleParked = () => transition(() => setPaneSize(pane.id, minimized ? 'normal' : 'minimized'), `${pane.title} ${minimized ? 'returned to workspace' : 'moved to Tools'}.`);
  /** Dock where the card sits now, at its current shape; falls back to its old slot when docking does not apply. */
  const returnToLayout = () => {
    const scene = pane.region === 'main' ? readDockScene(pane.id) : null;
    if (!scene || !ref.current) { useStore.getState().returnPaneToLayout(pane.id); return; }
    const dockedMain = scene.docked.filter((card) => card.region === 'main');
    const order = useStore.getState().panes.filter((item) => item.id === pane.id || dockedMain.some((card) => card.id === item.id)).map((item) => item.id);
    useStore.getState().dockPane(pane.id, returnTarget(rectOf(ref.current), dockedMain, scene.main, order));
  };
  const arrange = (choice: PlacementChoice) => {
    if (choice === 'fill') { setPaneSize(pane.id, 'maximized'); return; }
    const scene = readDockScene(pane.id);
    if (!scene) return;
    const store = useStore.getState();
    const height = Math.max(200, Math.round(ref.current?.getBoundingClientRect().height ?? 480));
    const row = store.panes.filter((item) => scene.docked.some((card) => card.id === item.id && card.region === 'main'));
    if (choice === 'left' || choice === 'right') {
      const width = Math.max(320, Math.floor((scene.main.width - GAP) / 2));
      store.dockPane(pane.id, choice === 'left'
        ? { region: 'main', anchorId: row[0]?.id ?? null, side: 'before', size: { width, height } }
        : { region: 'main', anchorId: row.at(-1)?.id ?? null, side: 'after', size: { width, height } });
    } else if (choice === 'top') store.dockPane(pane.id, { region: 'main', anchorId: row[0]?.id ?? null, side: 'before' });
    else if (choice === 'bottom') store.dockPane(pane.id, { region: 'bottom', anchorId: null, side: 'after' });
    else {
      if (pane.floating || pane.region !== 'main') store.dockPane(pane.id, { region: 'main', anchorId: row.at(-1)?.id ?? null, side: 'after', size: pane.size });
      const heights = new Map(scene.docked.filter((card) => card.region === 'main').map((card) => [card.id, Math.round(card.rect.height)]));
      heights.set(pane.id, height);
      useStore.setState({ panes: sideBySide(useStore.getState().panes, scene.main.width, heights) });
    }
  };
  const focusWriting = () => useWritingView.getState().focus(pane.id);
  const closeView = () => closePane(pane.id);
  const actions: ContextAction[] = [
    ...(isManuscript ? [{ label: 'Focus writing', run: focusWriting }] : []),
    ...(!minimized ? [{ label: maximized ? 'Restore pane size' : 'Expand pane', run: toggleMaximized }] : []),
    { label: minimized ? 'Restore to workspace' : 'Park in Tools', run: toggleParked },
    ...(pane.floating && !minimized ? [{ label: 'Return to layout', run: returnToLayout }] : []),
    { label: 'Close view', run: closeView, separator: true },
  ];
  const onToggleKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleMaximized(); }
  };

  return (
    <section
      ref={ref}
      id={`workspace-${pane.id}`}
      className={`pane pane-${pane.type} ${minimized ? 'is-min' : ''} ${maximized ? 'pane-maximized' : ''} ${focusPaneId === pane.id ? 'is-writing-focus' : ''}`}
      onPointerDownCapture={() => { if (!conversation && !consultationPreservesPaneOrder()) useStore.getState().raisePane(pane.id); }}
      onFocusCapture={() => { if (!conversation && !consultationPreservesPaneOrder()) useStore.getState().raisePane(pane.id); }}
    >
      {!conversation && <header className="pane-head" {...menu.bind(pane.title, actions)}>
        <button type="button" className="pane-title pane-move" aria-label={`Move ${pane.title}`} title="Drag to move; arrow keys nudge" onPointerDown={onMoveDrag}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 20 : 5;
            const delta = event.key === 'ArrowLeft' ? [-step, 0] : event.key === 'ArrowRight' ? [step, 0] : event.key === 'ArrowUp' ? [0, -step] : event.key === 'ArrowDown' ? [0, step] : null;
            if (delta) { event.preventDefault(); move(delta[0], delta[1]); }
          }}><span aria-hidden="true" className="pane-grip">⠿</span><span>{pane.title}</span></button>
        {isManuscript && !minimized && <button type="button" className="pane-tools-toggle"
          aria-label={toolsCollapsed ? 'Show writing tools' : 'Hide writing tools'} title={toolsCollapsed ? 'Show writing tools' : 'Hide writing tools'}
          aria-expanded={!toolsCollapsed}
          onPointerDown={(event) => { if (document.activeElement?.matches('textarea.draft')) event.preventDefault(); }}
          onClick={() => useWritingView.getState().setWritingToolsCollapsed(!toolsCollapsed)}>
          <Icon.Chevron up={!toolsCollapsed} /><span>Tools</span>
        </button>}
        {doc?.dirty && <span className="pane-dirty" title="unsaved">•</span>}
        {isManuscript && toolsCollapsed && !minimized && <button type="button" className="pane-focus-button" aria-label="Focus writing" title="Focus writing (Alt+Shift+F)"
          onPointerDown={(event) => { if (document.activeElement?.matches('textarea.draft')) event.preventDefault(); }}
          onClick={focusWriting}><Icon.Expand size={13} /> Focus</button>}
        {isManuscript && !minimized && <span className="pane-drag-space" aria-hidden="true" onPointerDown={onMoveDrag} />}
        <span className="pane-tools">
          {!minimized && !maximized && !tiled && focusPaneId !== pane.id && <CardPlacementMenu title={pane.title} onChoose={arrange} labels={PANE_PLACEMENT_LABELS} triggerClass="pane-arrange" />}
          <button className="pane-more" {...menu.trigger(pane.title, actions)}><Icon.Dots size={14} /><span>More</span></button>
          {pane.floating && !minimized && <button title="Return to layout" aria-label="Return to layout" onClick={returnToLayout}><Icon.Layers size={16} /></button>}
          <button title={minimized ? `Restore ${pane.title} to workspace` : 'Minimize'} aria-label={minimized ? `Restore ${pane.title} to workspace` : 'Minimize'} onClick={toggleParked}>
            {minimized ? <Icon.Expand /> : <Icon.Minus />}
          </button>
          {!minimized && <button type="button" className="pane-expand" onClick={toggleMaximized} onKeyDown={onToggleKey}
            aria-pressed={maximized} aria-label={maximized ? `Restore ${pane.title} to workspace` : `Expand ${pane.title} to full workspace`} title={maximized ? 'Restore' : 'Expand'}>
            <Icon.Expand />
          </button>}
          <button className="pane-close" title="Close" aria-label="Close" onClick={closeView}>
            <Icon.Close />
          </button>
        </span>
      </header>}
      <div className="pane-body"><PaneBody pane={pane} /></div>
      {!conversation && pane.sizeMode === 'normal' && <ResizeHandles label={pane.title} frame={ref} viewport={viewport} resize={(bounds, edge) => {
        if (tiled || pane.floating || edge.includes('n') || edge.includes('w')) useStore.getState().floatPane(pane.id, bounds);
        else resizePane(pane.id, bounds.width, bounds.height);
      }} />}
    </section>
  );
}

/** Keep each portal target stable while moving its DOM host between regions.
 * Moving the existing host preserves React state; a new portal target would
 * remount the tool and discard unsent questions or other local form state. */
function PaneMount({ pane, target, hidden, focused, order, panelMode, viewport, tiled, onFloat, transition, conversation = false, shareRow = false }: { shareRow?: boolean; pane: Pane; target: RefObject<HTMLDivElement>; hidden: boolean; focused: boolean; order: number; panelMode?: DrawerMode; viewport: WorkspaceViewport; tiled: boolean; onFloat: () => void; transition: WorkspaceTransition; conversation?: boolean }) {
  const [host] = useState(() => document.createElement('div'));
  const wasFocused = useRef(false);
  const movedFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    host.dataset.paneOrder = String(order);
    const next = Array.from(target.current?.children ?? []).find((child) => Number((child as HTMLElement).dataset.paneOrder) > order);
    target.current?.insertBefore(host, next ?? null);
    return () => {
      if (host.contains(document.activeElement)) movedFocus.current = document.activeElement as HTMLElement;
      host.remove();
    };
  }, [host, target, order]);
  useLayoutEffect(() => {
    const floating = pane.floating && pane.sizeMode === 'normal' && !focused && !conversation ? fitWindow(pane.floating, viewport) : undefined;
    host.className = `pane-slot${floating ? ' is-floating' : ''}`;
    host.id = `tool-content-${pane.id}`;
    host.hidden = hidden;
    if (panelMode) {
      host.setAttribute('role', panelMode === 'tabs' ? 'tabpanel' : 'group');
      host.setAttribute('aria-label', pane.title);
    } else {
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
    }
    if (panelMode === 'tabs') host.setAttribute('aria-labelledby', `tool-tab-${pane.id}`);
    else host.removeAttribute('aria-labelledby');
    const size = floating ?? (pane.sizeMode === 'normal' && !tiled && !conversation ? pane.size : undefined);
    host.style.width = size ? `${size.width}px` : '';
    host.style.height = size ? `${size.height}px` : '';
    host.style.flex = size ? '0 0 auto' : shareRow && !floating ? '1 1 320px' : '';
    host.style.left = floating ? `${floating.x}px` : '';
    host.style.top = floating ? `${floating.y}px` : '';
    host.style.zIndex = floating ? String(pane.floating!.layer) : '';
    // Reparenting can blur the textarea; restore focus after the host arrives.
    if (focused !== wasFocused.current) host.querySelector<HTMLTextAreaElement>('.draft')?.focus({ preventScroll: true });
    else if (movedFocus.current?.getClientRects().length) movedFocus.current.focus({ preventScroll: true });
    movedFocus.current = null;
    wasFocused.current = focused;
  }, [host, target, order, hidden, pane.id, pane.title, pane.size, pane.sizeMode, pane.floating, focused, panelMode, viewport, tiled, conversation, shareRow]);
  return createPortal(<PaneFrame pane={pane} tiled={tiled} viewport={viewport} onFloat={onFloat} transition={transition} conversation={conversation} />, host);
}

export function WorkspaceCanvas() {
  const consultation = useCharacterConsultation(state => state.current);
  const consultWritingRef = useRef<HTMLDivElement>(null);
  const consultCastRef = useRef<HTMLDivElement>(null);
  const panes = useStore((s) => s.panes);
  const rightWidth = useStore((s) => s.rightWidth);
  const bottomHeight = useStore((s) => s.bottomHeight);
  const setRightWidth = useStore((s) => s.setRightWidth);
  const setBottomHeight = useStore((s) => s.setBottomHeight);
  const focusPaneId = useWritingView((s) => s.focusPaneId);
  const projectId = useStore((s) => s.project?.id);
  const conversation = useConversationView(state => state.current);
  const conversationPane = conversation && conversation.projectId === projectId ? panes.find(pane => pane.id === conversation.paneId) : undefined;
  const conversationRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (conversation && !conversationPane) closeConversation(false); }, [conversation, conversationPane]);
  const workspaceId = useStore((s) => s.activeWorkspace);
  const transition = useWorkspaceMotion(projectId, workspaceId);
  const workbench = useWritingView((s) => s.workbench);
  const beforeWorkbench = useRef(new Map<string, Pane['sizeMode']>());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('tabs');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [layout, setLayout] = useState<TileLayout>('workspace');
  const tileRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const maximumRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const drawerKey = `muse:tool-drawer:${projectId}:${workspaceId ?? 'custom'}`;
  const docked = panes.filter((pane) => pane.sizeMode === 'minimized' && !pane.sessionOnly);
  const activeDockId = docked.find((pane) => pane.id === selectedId)?.id ?? docked[0]?.id;

  useEffect(() => {
    closeConversation(false);
    try { setDrawerMode(localStorage.getItem(drawerKey) === 'stack' ? 'stack' : 'tabs'); }
    catch { setDrawerMode('tabs'); }
    setDrawerOpen(false);
    setLayout('workspace');
    useWritingView.getState().setWorkbench(false);
    beforeWorkbench.current.clear();
  }, [drawerKey]);
  useEffect(() => { if (!docked.length) setDrawerOpen(false); }, [docked.length]);
  const closeDrawer = () => {
    setDrawerOpen(false);
    requestAnimationFrame(() => drawerTriggerRef.current?.focus());
  };
  useEffect(() => {
    if (!drawerOpen || focusPaneId || consultation) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('.floating-drawer, .modal-backdrop')) return;
      event.preventDefault();
      closeDrawer();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [drawerOpen, focusPaneId, consultation]);

  const onDragV = useDrag((dx) => setRightWidth(useStore.getState().rightWidth - dx));
  const onDragH = useDrag((_dx, dy) => setBottomHeight(useStore.getState().bottomHeight - dy));

  const setWorkbench = (enabled: boolean) => {
    const current = useStore.getState().panes;
    if (enabled) {
      beforeWorkbench.current = new Map(current.map((pane) => [pane.id, pane.sizeMode]));
      useStore.setState({ panes: current.map((pane) => ({ ...pane, sizeMode: isWorkbenchDocument(pane) ? pane.sizeMode === 'maximized' ? 'normal' : pane.sizeMode : 'minimized' })) });
    } else {
      useStore.setState({ panes: current.map((pane) => ({ ...pane, sizeMode: beforeWorkbench.current.get(pane.id) ?? pane.sizeMode })) });
      beforeWorkbench.current.clear();
    }
    useWritingView.getState().setWorkbench(enabled);
    setDrawerOpen(false);
  };
  const toggleWorkbench = () => transition(() => setWorkbench(!workbench), workbench ? 'Workspace arrangement restored.' : 'Companion tools moved to Tools.');

  const placeConversation = (placement: ConversationPlacement) => {
    if (!conversationPane) return;
    const id = conversationPane.id;
    const box = document.getElementById('quick-conversation')?.getBoundingClientRect();
    // Placement is an explicit return to the desk; temporary quick chat alone
    // never exits writing focus or a character consultation.
    finishCharacterConsultation(false);
    useWritingView.getState().focus(null);
    if (placement === 'workbench' && !workbench) setWorkbench(true);
    const state = useStore.getState();
    if (placement === 'workspace') {
      const top = document.querySelector('.canvas')?.getBoundingClientRect().top ?? 120;
      const bounds = fitWindow({
        x: box?.x ?? viewport.width - 480, y: top,
        width: box?.width ?? 440, height: Math.min(box?.height ?? 640, viewport.height - top - 24),
      }, { ...viewport, gutter: recallGutter(workbench, viewport.width) });
      const layer = Math.max(0, ...state.panes.map(pane => pane.floating?.layer ?? 0)) + 1;
      useStore.setState({ panes: state.panes.map(pane => pane.id === id
        ? { ...pane, sessionOnly: false, sizeMode: 'normal', floating: { ...bounds, layer } }
        : pane.sizeMode === 'maximized' ? { ...pane, sizeMode: 'normal' } : pane) });
      if (workbench) beforeWorkbench.current.set(id, 'normal');
      setDrawerOpen(false);
    } else {
      useStore.setState({ panes: state.panes.map(pane => pane.id === id
        ? { ...pane, sessionOnly: false, sizeMode: 'minimized' } : pane) });
      if (placement === 'tab' && workbench) beforeWorkbench.current.set(id, 'minimized');
      setDrawerMode('tabs');
      setSelectedId(id);
      setDrawerOpen(true);
    }
    closeConversation(false);
    requestAnimationFrame(() => {
      document.getElementById(`workspace-${id}`)?.querySelector<HTMLTextAreaElement>('.compose-row textarea')?.focus({ preventScroll: true });
    });
  };

  const openWorkbenchTool = (tool: WorkbenchTool) => {
    const state = useStore.getState();
    let pane = state.panes.find((pane) => tool.paneId ? pane.id === tool.paneId : pane.type === tool.type && pane.binding?.id === tool.bindingId);
    if (!pane) {
      state.openPane(tool.type, { title: tool.title, bindingId: tool.bindingId });
      pane = useStore.getState().panes.find((pane) => pane.type === tool.type && pane.binding?.id === tool.bindingId);
    }
    if (!pane) return;
    const fromQuickConversation = Boolean(useConversationView.getState().current);
    closeConversation(false);
    state.setPaneSize(pane.id, 'minimized');
    setSelectedId(pane.id);
    setDrawerOpen(fromQuickConversation || !(drawerOpen && selectedId === pane.id));
  };
  const captureDesk = (name: string): SavedDesk => {
    const state = useStore.getState();
    const view = useWritingView.getState();
    const visible = [...state.panes.filter(pane => !pane.sessionOnly)].sort((a, b) => (a.floating?.layer ?? 0) - (b.floating?.layer ?? 0)).flatMap((pane) => {
      const element = document.getElementById(`workspace-${pane.id}`);
      if (!element?.getClientRects().length) return [];
      const box = element.getBoundingClientRect();
      return [{ x: box.x / window.innerWidth * 320, y: box.y / window.innerHeight * 180,
        width: box.width / window.innerWidth * 320, height: box.height / window.innerHeight * 180,
        title: pane.title, document: pane.binding?.type === 'document' }];
    });
    const focused = state.panes.find((pane) => pane.id === view.focusPaneId);
    const focusDocumentId = focused?.binding?.type === 'document' ? focused.binding.id : undefined;
    return {
      version: 1, id: crypto.randomUUID(), name,
      panes: state.panes.filter(pane => !pane.sessionOnly).map(({ id: _id, sessionOnly: _sessionOnly, ...pane }) => pane),
      view: { layout, workbench, sidebarCollapsed: view.sidebarCollapsed, rightWidth: state.rightWidth, bottomHeight: state.bottomHeight,
        drawerMode, font: view.font, surface: view.surface, weight: view.weight, writingToolsCollapsed: view.writingToolsCollapsed, ...(focusDocumentId ? { focusDocumentId } : {}) },
      preview: consultationWorkspacePreview() ?? visible,
    };
  };
  const restoreDesk = (desk: SavedDesk) => transition(() => {
    closeConversation(false);
    finishCharacterConsultation(false);
    const state = useStore.getState();
    const view = useWritingView.getState();
    state.restoreDeskPanes(desk.panes);
    state.setRightWidth(desk.view.rightWidth);
    state.setBottomHeight(desk.view.bottomHeight);
    view.focus(null);
    view.setWorkbench(desk.view.workbench);
    view.setSidebarCollapsed(desk.view.sidebarCollapsed);
    view.setFont(desk.view.font);
    view.setSurface(desk.view.surface);
    view.setWeight(desk.view.weight);
    if (typeof desk.view.writingToolsCollapsed === 'boolean') view.setWritingToolsCollapsed(desk.view.writingToolsCollapsed);
    setLayout(desk.view.layout);
    setDrawerMode(desk.view.drawerMode);
    setDrawerOpen(false);
    beforeWorkbench.current.clear();
    if (desk.view.focusDocumentId) {
      const id = desk.view.focusDocumentId;
      requestAnimationFrame(() => {
        const pane = useStore.getState().panes.find((item) => item.binding?.type === 'document' && item.binding.id === id);
        if (pane) useWritingView.getState().focus(pane.id);
      });
    }
  }, `Desk restored: ${desk.name}.`);

  const maximized = panes.find((p) => p.sizeMode === 'maximized' && p.id !== conversationPane?.id);
  const sharing = sharesRow(panes);
  const active = panes.filter((pane) => !pane.sessionOnly && pane.sizeMode !== 'minimized' && !pane.floating && pane.id !== conversationPane?.id);
  const isTiled = (pane: Pane) => layout !== 'workspace' && pane.binding?.type === 'document' && pane.sizeMode === 'normal' && !pane.floating && pane.id !== focusPaneId;
  const rw = active.some((pane) => pane.region === 'right' && !isTiled(pane)) ? rightWidth : 0;
  const bh = active.some((pane) => pane.region === 'bottom' && !isTiled(pane)) ? bottomHeight : 0;

  // Expanded panes restore with Escape. This stays out of the way of writing
  // focus (App owns that Escape), browser fullscreen (the browser owns it),
  // and focus layers, modals, and the tool drawer, which each consume their
  // own Escape first. Ordering: layer → drawer → maximized pane → focus.
  const focusLayerOpen = useWritingView((s) => Boolean(s.focusLayer));
  const maximizedId = maximized?.id ?? null;
  useEffect(() => {
    if (!maximizedId || focusPaneId || focusLayerOpen || consultation) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('.floating-drawer, .modal-backdrop')) return;
      if (document.fullscreenElement) return;
      if (document.querySelector('.modal-backdrop') || document.querySelector('.tool-drawer:not([hidden])')) return;
      event.preventDefault();
      useStore.getState().setPaneSize(maximizedId, 'normal');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximizedId, focusPaneId, focusLayerOpen, consultation]);

  return (
    <>
    <CharacterConsultation writingRef={consultWritingRef} castRef={consultCastRef} />
    <WorkspaceToolbar layout={layout} workbench={workbench} onWorkbench={toggleWorkbench} captureDesk={captureDesk} restoreDesk={restoreDesk} onLayout={(next) => { setLayout(next); if (next !== 'workspace') useStore.getState().tileDocuments(); }} />
    <div
      className={`canvas ${maximized ? 'canvas-single' : ''}`}
      style={{
        gridTemplateColumns: `minmax(0,1fr) ${rw ? '7px' : '0px'} ${rw}px`,
        // min-content floors let the desk grow past one viewport and scroll
        // (Phase A) instead of crushing every docked pane into view.
        gridTemplateRows: `minmax(min-content,1fr) ${bh ? '7px' : '0px'} ${bh}px`,
      }}
    >
      <div ref={mainRef} className="region region-main" hidden={Boolean(maximized)}>
        <div ref={tileRef} className={`document-tiles tiles-${layout}`} hidden={!panes.some(isTiled)} />
      </div>
      <div ref={rightRef} className="region region-right" hidden={Boolean(maximized) || rw === 0} />
      <div ref={bottomRef} className="region region-bottom" hidden={Boolean(maximized) || bh === 0} />
      <div ref={maximumRef} className="region region-maximum" hidden={!maximized && !focusPaneId} />
      {!maximized && rw > 0 && <div className="split split-v" onPointerDown={onDragV} title="Drag to resize" />}
      {!maximized && bh > 0 && <div className="split split-h" onPointerDown={onDragH} title="Drag to resize" />}
      {!active.length && <div className="canvas-empty workspace-empty-message">
        <Icon.Feather size={56} />
        <p className="empty-title">{docked.length ? 'Your tools are tucked away.' : 'Start writing your story…'}</p>
        <p className="empty-sub">{docked.length
          ? 'Open the tool drawer to bring one back.'
          : `Use the cards ${viewport.width <= 700 ? 'above' : 'on the left'} to bring your ideas to life.`}</p>
      </div>}
    </div>
    {createPortal(<div ref={floatingRef} className="workspace-floating-layer" hidden={Boolean(focusPaneId || consultation)} />, document.body)}
    {workbench && <WorkbenchRail hidden={Boolean(focusPaneId || consultation)} open={drawerOpen} selectedId={activeDockId} onOpen={openWorkbenchTool} />}
    <ToolDrawer panes={docked} open={drawerOpen} hidden={Boolean(focusPaneId || consultation || conversationPane)} mode={drawerMode} workbench={workbench}
      selectedId={activeDockId} contentRef={drawerRef} triggerRef={drawerTriggerRef}
      onToggle={() => setDrawerOpen((open) => !open)} onClose={closeDrawer} onSelect={setSelectedId}
      onMode={(mode) => {
        setDrawerMode(mode);
        try { localStorage.setItem(drawerKey, mode); } catch { /* Keep session preference. */ }
      }} />
    <QuickConversation pane={conversationPane} contentRef={conversationRef} onPlace={placeConversation} />
    <DockPreview />
    {panes.map((pane, order) => <PaneMount key={pane.id} pane={pane} order={order} shareRow={sharing.has(pane.id)} viewport={{ ...viewport, gutter: recallGutter(workbench, viewport.width) }} focused={pane.id === focusPaneId}
      conversation={pane.id === conversationPane?.id}
      transition={transition} tiled={isTiled(pane)} onFloat={() => setDrawerOpen(false)}
      panelMode={!consultation && pane.id !== conversationPane?.id && pane.sizeMode === 'minimized' && pane.id !== focusPaneId ? drawerMode : undefined}
      target={pane.id === conversationPane?.id ? conversationRef : consultation?.paneId === pane.id ? consultWritingRef : consultation?.castPaneId === pane.id ? consultCastRef : pane.id === focusPaneId ? maximumRef : pane.sizeMode === 'minimized' ? drawerRef : pane.id === maximized?.id ? maximumRef : pane.floating ? floatingRef : isTiled(pane) ? tileRef : pane.region === 'main' ? mainRef : pane.region === 'right' ? rightRef : bottomRef}
      hidden={pane.id === conversationPane?.id ? false : consultation ? pane.id !== consultation.paneId && pane.id !== consultation.castPaneId : pane.sessionOnly ? true : pane.id === focusPaneId ? false : pane.sizeMode === 'minimized' ? drawerMode === 'tabs' && pane.id !== activeDockId : Boolean(maximized && pane.id !== maximized.id)} />)}
    </>
  );
}
