![Muse · Mobilize](docs/images/banner.png)

# Muse · Mobilize

> A writers' room you can assemble around the page.

A local-first, artifact-centered multi-agent creative workspace. The manuscript
is a plain Markdown file on your disk; agents orbit it and propose reviewable
patches. Nothing is written into your draft without your explicit accept.

## Why this exists

Before anything becomes a page, it starts as an idea. I've always been someone
with a lot of them — the follow-through and total execution has, honestly,
sometimes lagged behind, maybe even without meaning to. But the ideas never
stop, and I always want to be *making* something.

Muse · Mobilize is for that kind of person: someone who has the ideas and
loves to create, and wants tools that meet them where they are instead of
forcing one workflow on everyone. If you want to strategize — lay your whole
story out in front of you, arrange your desk and your workspace exactly how
your head works, see the world you're building instead of scrolling through
it — you can do that here. And if a blank Google Doc just isn't cutting it
and you'd rather have the world of your story visibly around you as you go,
this gives you that too. If you just want to write, plain and simple, you can
do that too.

The whole point of MM is to get the idea moving, and to let the story grow.

## Screenshots

| Quick Muse conversation | Reviewed project changes |
|---|---|
| ![Muse beside the manuscript with Workspace, Workbench, and Tools tab placement controls](docs/images/Muse_Conversation.png) | ![A character field proposal showing its destination and Before/After preview before applying](docs/images/Muse_Reviewed_Change.png) |

These two views use a sample project and an offline example response.

| Manuscript drafting | Notes beside the draft |
|---|---|
| ![Chapter draft with page, font, typewriter, and focus controls](docs/images/Main-Draft_Artifact.png) | ![Notes Board open beside a manuscript page](docs/images/Notes_with_writing.png) |

| Scene Board | Plot Through-line |
|---|---|
| ![Scene Board with story material and a planned scene](docs/images/Scene_Board.png) | ![Plot Through-line with beat cards and a focused beat folio](docs/images/Plot_Map.png) |

| Living Atlas | Character profiles |
|---|---|
| ![World map with placed landmarks and a lore panel](docs/images/Map.png) | ![Cast in motion and a selected character dossier](docs/images/Character_profiles.png) |

| Agent Studio | Saved Desks |
|---|---|
| ![Agent Studio roster and settings with a legacy scope notice](docs/images/Agent_Studio.png) | ![Saved desks with numbered previews, reordering, and clearly placed Remove controls](docs/images/Custom_desk_formatting.png) |

| Story Connections | Notes on a scene |
|---|---|
| ![Shared tags, linked records, and notes in Story Connections](docs/images/Connections_links_tags.png) | ![Scene note thread open beside its scene folio](docs/images/Notes_all_throughout.png) |

## Run it

**Requirements:** Node 22 or newer. The repo's `.nvmrc` pins 22, so `nvm use` picks it up. On older Node, `npm run dev`, `build`, `test`, and `test:browser` stop with a one-line message instead of failing later. The runtime API listens on 127.0.0.1 only, including during `npm run dev:phone`: the phone talks to Vite's dev server, which listens on your network and forwards `/api` to the runtime. That forward has no login, so while phone testing runs, anyone on the same Wi-Fi can reach your projects — use it only on a network you trust and stop it when you are done. The API also refuses requests addressed to any domain name other than localhost (a guard against DNS rebinding); set `MUSE_ALLOWED_HOSTS=name1,name2` if you deliberately serve it under another name.

```bash
npm install
npm run dev
```

Then open **http://localhost:5177** (Vite opens it for you).

Port `5177` is frontend; `5178` is runtime API. Vite uses strict port binding so
duplicate `npm run dev` commands fail clearly instead of moving the frontend
onto the API port and creating a proxy-loop 500. If `5177` is already in use,
use the existing Muse tab, or stop the duplicate dev process before restarting.

Two processes start:

| process | port | what it is |
|---|---|---|
| `web` | 5177 | Vite + React workspace shell |
| `server` | 5178 | project runtime: filesystem, events, agents, model providers |

No API key is needed to try it. The default provider is **Mock (offline)**,
which walks the whole path — it comments on your real selection, raises a real
consultation with another agent, and proposes a real patch anchored to your text.

To let a few invited writers use Muse in a browser, each with a private copy, see
[Host MM-beta](deploy/beta/README.md).

## Writing surface

**Premise Builder**, under Story Idea, keeps one working premise, five logline
slots, and saved variants per project. Ask Muse for what-if ideas, then keep or
promote one; the previous working premise becomes a variant. Agents receive the
saved working premise as shared project context.

**Constraint Generator** rolls five writing prompts: three draw from character,
place, and object or rule canon when available; two come from a built-in craft
deck. Lock or reroll slots, pin the set above manuscript pages, and tick off
constraints as you meet them. Rolls work offline; pinned sets survive reload
and travel with project backups.

**Agent Studio** creates and duplicates agents, assigns individual records or
whole categories, previews model context, and saves groups as reusable
arrangements. Managed agents use enforced assignments and writer-mediated
excerpt sharing. Existing agents remain labeled as legacy until configured.

**Project Binder** arranges documents, story cards, and Sources into a readable
HTML presentation with PDF print styles. Save or edit its JSON recipe, or
download a ZIP containing the presentation and a restorable saved-project
backup. See [Agent Studio and Project Binder](docs/using-agent-studio-and-project-binder.md).

**Story Studio** transfers selected saved manuscript documents and chosen images
into an independent Studio adaptation. Arrange chapters, review formatting, then
import the downloaded `.storyweaver.json` into the updated local Studio. Each
chapter becomes one scene; paragraphs, headings, dividers, bold and italics
survive. Repeated imports create separate Studio project slots. The portable
edition limit is 64 MiB, separate from full-project recovery capacity.
See [Story Studio editions](docs/story-studio-editions-contract.md).

**Vortex comic pages** enter the open project through **Reference Board → Import Vortex page**. Choose a `.vortex-muse.json` package, inspect its preview, then pin it. Version 2 packages keep panel art, layout, and lettering positions with the finished image. Each image reference has **Edit in Vortex**: the local server opens that exact page in a new tab; **Save back to Muse** updates the same reference, keeps its prior preview, and returns to its editor. Older packages and ordinary images open as one flat panel; lettering already inside that image cannot be moved. The edit link needs a Vortex checkout beside Muse (`../Vortex/Vortex.html`), or `MUSE_VORTEX_HTML_PATH` set to its absolute path. This remains a reference workflow, not a Muse adaptation project.
Vortex writing can enter separately as Markdown through **Sources**.

The original blue, mist, sage, and sand palette now has an etched-glass treatment:
subtle inset edges, frosted drawers, recessed fields, and locally bundled Inter
Variable. Headings are light; manuscript text keeps a readable regular weight.
At 700px and below, tools form a horizontal rail. Drafting panes stack when the
workspace is narrow without changing the saved desktop arrangement.
Reduced-motion and transparency preferences have explicit CSS fallbacks.

**Drafting, Planning, and Review** have workspace tabs. The manuscript editor
adds page-width presets and a width slider, text zoom, typewriter scrolling,
and a Focus button. **Page** groups surface, font, weight, reading width, and
the optional guard against Space or Enter replacing a long selection. Editing
actions stay beside the manuscript; selection actions appear when text is selected.
**Saved Desks** remember pane arrangements, can include writing
focus, and can be reordered or recalled by number. `Alt+Shift+D` finds a desk;
`Alt+Shift+0` restores the previous arrangement. Desk layouts stay in this
browser for this project, outside portable project backups.

In **Desks**, **Writing with reference** is an optional starting arrangement:
choose an open manuscript and reference pane, then select **Use writing desk**.
It gives prose more space, folds writing tools, and parks other panes in the
tool drawer. Narrow screens stack the reference below the manuscript.
**Previous arrangement** restores the prior layout and tools setting; save the
new arrangement under a name to recall it later. Existing desks remain unchanged.
Each document shows its own word count and save state beneath the writing field.
Short title cues show where panes go when parked or when a desk is restored;
live text stays in place at its final size. Drawer openings use a brief slide.
System reduced-motion settings skip travel and retain text feedback.

Right-click a pane header for focus, expand, park, restore, or close-view actions.
Right-click an atlas landmark to edit it, open its linked lore page, or manage
tags and links. **More** buttons expose the same actions on pane headers and
atlas details/pages, including touch screens. Focus a header control or landmark
and press `Shift+F10` (or the Menu key); use arrows to navigate and `Escape` to
return focus. Manuscripts and form fields retain native text context menus.

Normal workspace panes and floating record editors resize from all four borders
and corners. The opposite edge stays anchored; top/left resizing or resizing a
tiled pane lifts it into a floating window, with **Return to layout** available.
The bottom-right handle also supports arrow keys (Shift for larger steps).
Live writing and unfinished card forms stay mounted throughout resizing.

Atlas Pages, landmark details, and Canon distinguish summaries, facts, labels,
and metadata through size, weight, and spacing. Existing fonts and manuscript
appearance settings remain independent of these reference views.

In **Drafting**, **Characters** temporarily pairs the active manuscript with Cast.
Below 1,000px of content width, character reference becomes a sheet with a
persistent **Return to writing** action. Return restores your selection and
reading position; unfinished character edits stay in the same parked form.
Use **Save changes** to save, **Cancel** to discard, or **Open full Cast** for the
normal workspace. Escape steps from editor to character detail, then back to
writing. Saved Desks retain the underlying arrangement.
See [character consultation decisions and verification](docs/architecture/ADR-002-character-consultation.md).

See [design and responsive verification](docs/design-2026-09-05.md).

Short phone and landscape screens now scroll vertically to preserve the working
canvas. Touch devices get larger primary controls and a visible writing-focus
exit. See [mobile audit and device-testing limits](docs/mobile-audit-2026-09-12.md).
Run the touch-enabled checks with `npm run test:browser -- e2e/mobile.spec.ts`.

To test on your own phone, stop any existing `npm run dev`, run
`npm run dev:phone`, and open the terminal's **Network** URL in Safari or Chrome
on the same trusted Wi-Fi. Keep the computer running. While `dev:phone` runs, anyone on the same Wi-Fi can open Muse at that Network URL. This serves the existing
web app; Expo Go is not needed. See [phone testing steps](docs/testing-on-your-phone.md)
for setup, troubleshooting, and the hands-on checklist.

Manuscript **Focus** also offers **Hide controls** for a quiet page and optional
browser **Fullscreen**. A small feather restores controls. **Story cards** or
**Alt+Shift+K** opens editable story records. Characters use the consultation
flow above; other records keep their existing floating editors. Escape dismisses
the current layer before leaving writing focus. Card drafts recover locally when the
same form is reopened; save them to include their contents in project backups.
Browser fullscreen Escape is controlled by the browser.
See [quiet focus and story cards](docs/quiet-focus-and-story-cards-2026-09-06.md).

## Muse conversations and reviewed changes

Open **Muse** in the workspace toolbar or press **Alt+Shift+M** while writing or
editing a non-modal card. Quick conversation appears above floating and expanded
panes, so you can keep Themes or your manuscript open. **Escape** or **Close
conversation** returns Muse to its previous placement. Story Idea's Muse entry
and Agent Studio's **Open conversation** use the same view.

Use **Place in** to keep the conversation where you want it:

| Destination | Behavior |
|---|---|
| **Workspace** | A movable card with resizing from every border and corner. **Return to layout** docks it beside other panes. Expanded panes return to normal size. |
| **Workbench** | Opens the conversation in the tool drawer and enables the Workbench rail for recall. Other companion tools park in Tools. |
| **Tools tab** | Opens Muse as the selected tab in Tools, without enabling Workbench. If Workbench is already active, it stays active. |

Placement leaves writing focus or character consultation. It moves the same
conversation: unsent questions, replies, and reply controls stay intact. Use
**Desks → Save desk** to retain the arrangement. Opening chat does not automatically
share the card you are viewing or broaden the agent's assigned context.

**Discuss this card** on Theme, Character, Scene, and Plot cards opens Muse with
an editable text snapshot. From an open editor it includes the visible draft,
even before saving. Review **Card excerpt to share**, edit or remove it, then ask
your question. Linked records and images are excluded; the excerpt accompanies
Muse's usual context for that question only. Long cards are visibly trimmed to
12,000 characters. Failed sends keep the question and excerpt for retry.
Manuscript selection, Sources search, and Plot's **ask Architect** also open
foreground conversations without collapsing the work beneath them.

Responses render headings, emphasis, lists, quotes, and code. **Copy response**
copies the original text. To put useful advice into your project, open **Send to
project**, choose a destination, edit the excerpt, and select **Preview change**.
Nothing changes until you select **Apply to project**.

| Destination | Reviewed change |
|---|---|
| Manuscript, outline, notes, or lore document | Append text, or replace the exact selected passage when available. Uses normal document autosave and Undo. |
| Premise | Save an excerpt of up to 600 characters as a variant; promote it in Premise when ready. |
| Character | Story function, role, goals, fears, physical description, or vision/audio/proximity summary. |
| Scene | What happens or why the scene exists. |
| Plot | Summary, goal, conflict, stakes, outcome, or notes. |
| World | Summary, era, atmosphere, or significance. |

Record transfers target an existing record and one chosen field. Append or replace,
then review the complete **Before/After** values. Goals and fears use one item per
line. Record excerpts accept up to 12,000 characters; unrelated fields, images,
links, and layout coordinates stay intact. If the record changes after preview,
preview again. Save or cancel its open, parked, or recovered editor before applying.
Accepted record changes participate in **Undo saved change**.

**Share advice with another agent** sends only the excerpt you choose for that
run and opens the recipient's conversation. Your original unfinished question stays
in its conversation.

## Writing trust and connections

**Connections** ties shared tags to story records and manuscript passages.
Select text and type **`!#`**, or use **Tag / link**, to open the picker without
leaving command tokens in prose. Tags survive renames; backlinks navigate only
when their quote and context still match. Record cards remain editable in focus.

**Notes** attach to story cards, whole documents, or saved manuscript passages.
Use **Notes** on a card or **Note** beside the manuscript editor. Type `@Muse`
in a thread for a reply grounded in the saved card or passage and the agent's
allowed context. Failed replies keep your note and offer Retry. The **Notes
Board** gathers threads for editing, resolving, trashing, restoring, and
filtering by tag. Notes can carry shared tags and links to other story records;
**Connections** shows notes on a selected record and notes linked from elsewhere.
Combining notes is limited to the same card and, for passage notes, the same
passage. Passage notes retain their saved quote if edited text can no longer be
matched unambiguously. Notes live in `threads/threads.json` and are included in
project backups. See [card threads and passage notes](docs/card-threads-2026-10-06.md).

Unfinished documents and the seven card forms have browser-local recovery.
**Backups** downloads saved project files and restores them as a separate project,
never over the original. Save tool forms first: browser recovery and Saved Desks
are not portable backups. See [features, limits, and acceptance checklist](docs/writing-trust-and-connections-2026-09-06.md).

## Story repository preparation

The optional **Mobilize** skill in `skills/mobilize/` prepares an existing story
repository for Muse through a read-only mapping preview and an approved JSON
bundle. Sources remain verbatim; a provenance receipt travels with the documents.
Restore the bundle through **Backups** as a new project. Version 1 does not extract
structured lore cards or synchronize an existing project.

See [Mobilize and export roadmap](docs/mobilize-and-export-roadmap.md) for scope,
testing, and the separation between project archives and future novel/comic output.

## The golden path

1. A project is created for you on first run, seeded with a short chapter.
2. Highlight a few sentences in the centre pane.
3. The bar above the draft lights up: **Ask → Muse / Continuity / Editor / Architect / Senna**.
4. The agent reads only its declared scope, and may consult another agent —
   you see the consultation, the question, and the reply.
5. A **Proposed revision** card appears: before, after, and the reason.
6. **Accept**, **Reject**, or **Modify** the replacement text and then accept.
7. The change lands in the draft, a snapshot is taken, and the activity log records it.
8. Keep typing. Nothing blocks.

## Using a real model

To let a trusted person try Muse remotely, use the
[isolated, email-protected trial](docs/sharing-trial.md). It has separate projects
and credentials, locked host settings, and bounded AI use. Keep the everyday
development server private.

Open **Settings** (cloud icon top-right). Fast lane puts common hosted engines first:

- **OpenAI** — Responses API, default preset `gpt-5`.
- **Google Gemini** — Interactions API, default preset `gemini-3.7-flash`.
- **xAI / Grok** — Responses API, default preset `grok-4.6`.
- **Anthropic** — Messages API remains available under Local & other.
- **Ollama** — free local shelf with one-click model download and activation.

Choose an engine, use **Create key**, paste one key, choose a preset, then
**Save & check**. Checks are explicit because they send a tiny billable request.
Keys stay in `~/.muse-mobilize/settings.json` on this machine, never inside the
story folder or git, with owner-only file permissions. The server returns only
key-present flags to the browser. Hosted calls set `store: false` where the
vendor API supports it.

Developers and CI can skip paste flow with standard environment variables:

```bash
OPENAI_API_KEY=… npm run dev
GEMINI_API_KEY=… npm run dev
XAI_API_KEY=… npm run dev
```

An agent whose file says `provider: default` follows this setting. Agent
identities never change when the engine does.

### Free local fast start

Install [Ollama](https://ollama.com/download) once, then open **Settings → Free
local → Ollama**. Choose a model and press **Download & use**. Muse streams
download progress and switches default agents only after Ollama reports success.

| choice | download | fit |
|---|---:|---|
| Qwen 3.5 Tiny | 1.0 GB | fastest notes and short passes |
| Phi-4 Mini | 2.5 GB | compact structured reasoning |
| Qwen 3.5 4B | 3.4 GB | recommended drafting/agent balance |
| Muse Glimmer 30B | 18 GB | heavyweight local agent work |

Local use needs no API key and has no per-token charge. Hardware still matters:
larger models need more RAM and run slower. Advanced settings preserve custom
Ollama URLs and manually installed model names.

Adding another provider should stay small. See [Provider adapter guide](docs/providers.md).

## Your project on disk

```
~/MuseProjects/<your-story>.muse/
├── project.json
├── manuscript/chapter-01.md      ← plain Markdown, open it anywhere
├── outline/outline.md
├── notes/scratchpad.md
├── canon/
│   ├── canon.json                ← portable entities, facts, statuses, evidence
│   └── characters/
├── plot/plot.json                ← branching through-line, folios, and typed edges
├── scenes/scenes.json            ← scene lanes, story references, beats, and dialogue
├── premise/premise.json          ← working premise, logline slots, and variants
├── constraints/constraints.json  ← pinned writing constraints
├── threads/threads.json          ← card, document, and passage notes
├── connections/connections.json  ← shared tags, links, and passage anchors
├── media/canvases/default.json   ← media canvas storage and API; no Media Desk UI yet
├── agents/*.yml                  ← edit these to change an agent
├── workspaces/*.json
└── .muse/
    ├── events.jsonl              ← append-only creative history
    └── snapshots/                ← taken before every accepted patch
```

Edit `agents/*.yml` in any text editor and reload the browser: scope,
permissions, budgets and system prompts are all yours.

## Editing an agent

```yaml
context:
  scope: [selection, current_scene, notes]   # what it may see
communication:
  may_contact: [continuity, architect]       # who it may consult
budget:
  max_steps: 3                               # consultation rounds, enforced by the runtime
```

Permission is checked in both directions before any agent-to-agent contact, and
a refused contact is written to the event log.

## Characters workspace

Click **Characters** to bring cast workspace into focus. It is a domain surface,
not another launcher menu:

- Connected cast line for selecting active story characters.
- Focused dossier with story function, physical presence, goals, fears, and canon trail.
- Vision, Audio, and Proximity sensory bands with hierarchical indicators.
- Category filters such as `active cast`, `council`, or `protagonist`.
- Edge drawer for creating or revising character profiles with multi-image upload, drag/drop, links, captions, and cover portrait.
- Direct handoff to matching character agent or Continuity canon.

Character profile contract lives at `schemas/character-profile.schema.json`.

## World Building workspace

Click **World Building** to open the Living Atlas directly. Canvas mode is the
default domain surface instead of another launcher menu:

- Pan and zoom an open spatial field; drag landmarks to persistent positions.
- Add places, factions, objects, events, rules, and lore through an edge drawer.
- Record era, atmosphere, story significance, categories, aliases, and summary.
- Attach multiple uploaded or linked images; first image becomes landmark/page cover.
- Draw relationship threads backed by proposed canon facts.
- Use **Pages** for an editorial atlas index and open bound lore documents.
- Move focused landmarks with arrow keys; hold Shift for larger steps.

World profile contract lives at `schemas/world-profile.schema.json`.

## Plot Outline workspace

Click **Plot Outline** to open a braided story current directly. It is a
narrative-order surface rather than a card board or spatial world map:

- Arrange beat, turn, reveal, climax, and resolution knots along telling order.
- Expand manuscript strips in place or open a focused folio with goal, conflict,
  stakes, outcome, and planning notes.
- Attach multiple uploaded or linked visual references; first image marks plot beat.
- Draw typed `sequence`, `branch`, `merge`, and `cause` threads between beats.
- Give every thread its own path text and revise that text/type directly from a beat folio.
- Bind a beat to a manuscript or planning document for direct page handoff.
- Drag knots or move them with arrow keys; hold Shift for larger steps.
- Add up to three optional World Atlas anchors per beat. World pins stay hidden
  until requested; Atlas backlinks appear only on referenced landmarks.

Plot graph contract lives at `schemas/plot-graph.schema.json`.

## Scenes workspace

Click **Scenes** to open storyboard directly:

- Each scene becomes horizontal beat lane grouped by story section.
- Add, revise, and reorder small dramatic beats through scene folio.
- Drag Characters, Themes, Locations, and Plot nodes from story-material rail
  into any scene. Clicking resource adds it to selected scene for keyboard use.
- References use stable canon/plot IDs, so source names and descriptions remain
  authoritative.
- Bind scene to manuscript page, record purpose/status, and hand selected scene
  directly to Dialogue table.

## Dialogue workspace

Click **Dialogue** for script/table-read surface tied to selected scene:

- Write and reorder spoken lines by canon-backed speaker.
- Track subtext separately from audible dialogue.
- Record speaker knowledge, belief, or misunderstanding at each line.
- Mark manual voice check as `unchecked`, `in_voice`, or `review`, with note.
- Open bound manuscript draft or return to exact scene on storyboard.

Scenes and Dialogue share portable contract at `schemas/scene-board.schema.json`.

## Themes workspace

Click **Themes** to follow motif movement through manuscript order:

- Create a theme with motif, dramatic question, and working description.
- Mark each scene as `appears`, `echoes`, `fades`, or `resolves`.
- Read gaps and returns directly across scene columns instead of maintaining a
  separate planning board.

## References workspace

Click **References** for story-linked research and visual memory:

- Collect uploaded images, quotations, and web sources in one moodboard.
- Keep captions, attribution, source URLs, and private working notes together.
- Link each reference to stable Character, World, Plot, Scene, Theme, or Document
  IDs so renamed story material keeps its connection.

## Goals workspace

Click **Goals** to set current-session intent and a manuscript milestone route:

- Record one session focus plus optional word and minute targets.
- Order milestones, assign status and due date, and track optional word targets.
- Keep manual completion authoritative when a numeric target reaches its ceiling.

## Progress workspace

Click **Progress** for an editorial record derived from project truth:

- Read current manuscript words and event-derived word flow.
- See completed, active, and planned scenes without duplicating scene state.
- Revisit unresolved revision metadata from the append-only project history.

## Canon and continuity

Use **canon trail** inside Characters or World Building workspace. Plot Outline
may reference canon-backed World landmarks without copying their data.

- Create stable character, location, organization, object, event, rule, or lore entities.
- Capture facts as `idea`, `proposed`, `established`, `canonical`, `retconned`, or `deprecated`.
- Highlight manuscript text before capturing a fact to attach exact evidence.
- Promote facts explicitly; new facts default to `proposed`.
- Continuity receives status-labelled canon and privileges `established` and `canonical` facts.

Canon stays in readable JSON inside story project. Older projects need no migration;
missing `canon.json` behaves as empty canon until first entity or fact is captured.

## Tests

```bash
npm test
```

Covers canon persistence, character profiles and sensory metadata, world
profiles and canvas coordinates, branching plot persistence, scene/theme
occurrences, reference and goal stores, derived progress, managed image
validation, sparse World anchors, stable relationship edges, fact promotion,
evidence-aware context, provider request/redaction contracts, agent output
parsing, patch anchoring, stale-patch refusal, media canvas writes and assets,
premise and constraint stores, and note threads and passage anchors.
Reviewed record proposals also cover allowed fields, stale-record rejection,
unrelated-field preservation, and saved-change Undo.

Frontend logic checks cover reply rendering, exact-passage replacement, border
resize geometry, and shortcut matching:

```bash
node --import tsx --test web/test/*.test.ts
```

Browser acceptance tests use real Chromium, the frontend, and the API against a
fresh temporary project store. They do not use your projects or provider settings.

```bash
npx playwright install chromium
npm run test:browser
```

The runner owns ports 5277/5278 and removes its temporary project directory when
it exits. Keep those ports free; normal development remains on 5177/5178. Tests
cover uploads, Themes, References, Goals, Progress, Premise Builder, Constraint
Generator, saved desk shortcuts, card and passage notes, and phone-sized writing
layouts, including save/reload, failed-save retry, and revision recovery. Failure traces
and screenshots appear in `test-results/`; HTML report is in `playwright-report/`.

Focused checks for Muse access, placement, output, and reviewed transfers:

```bash
npm run test:browser -- e2e/quick-conversation.spec.ts e2e/conversation-placement.spec.ts e2e/desk-edges-output.spec.ts e2e/record-proposals.spec.ts
```

See [acceptance results](docs/acceptance-2026-09-04.md) for tested behavior,
regressions fixed, and remaining coverage limits.

## Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for setup, PR
expectations, and testing. Participation is governed by the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT. See [LICENSE](LICENSE). Your manuscripts, notes and project files are
yours; the code is too: fork it, embed it, build on it.

## What is not built yet

Semantic retrieval, watchers, Writers' Room orchestration, frozen readers,
version-control branches, plugins, desktop packaging, and the Media Desk UI.
Media canvas storage, asset delivery, undo, and backup support already exist.
Inline passage-note highlights and gutter markers are also pending. See
`muse-mobilize-handoff/MUSE_MOBILIZE_HANDOFF.md` §32 for longer-term plans.

Mobile atlas gestures and Undo/Redo: [usage and history limits](docs/mobile-editing-and-undo.md).
