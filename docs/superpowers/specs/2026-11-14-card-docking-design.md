# Cards click onto the desk

Date: 2026-11-14. Directions approved by the writer ("1&2: yes"); short design.

## Intent

Screencast: Sources, Chapter One and Muse side by side. Chapter One was floated, then "Return to
layout" put it back full width under the floating Sources card; the writer dragged cards around to
line them back up. Floating cards always sit above docked ones, dropping never docks, and the main
column stacks cards vertically, so two docked cards cannot sit side by side at all.

The writer wants: drag a card onto the desk and it clicks into place in its current shape, if the
shape and size permit; the four-square "Arrange" menu on every card, not just form cards.

## Approaches

- **A. Docked row layout + drop zones (chosen).** The main column becomes a wrapping row: a card
  with a set width keeps it and sits beside others; a card without one takes a full row (today's
  stacked look). Dragging shows a landing preview at the edge of a docked card; release docks there.
- B. Snap floating cards to each other's edges, never dock. Keeps the layer problem the video shows.
- C. Fixed grid slots (2×2). Cards lose their own shape, which is what the writer asked to keep.

## Design

- **Main region:** `flex-direction: row; flex-wrap: wrap`. A sized card (`pane.size`) keeps its width
  and height. An unsized card takes a full row, unless it sits next (in pane order) to a sized card:
  then it shares that row and fills what is left (`flex: 1 1 320px`). Nothing is stored for that, so
  when the sized card leaves, the neighbour is full width again. `.document-tiles` stays a full row.
  At 700px and below the main region stacks as today and widths cap at 100%.
- **Drop zones while dragging a card header** (pointer, decided on release; arrow-key nudges never
  dock):
  - left or right edge strip of a docked main or bottom card (25% of its width, 48 to 140px): beside it;
  - top or bottom strip of a docked right-column card: above or below it;
  - the empty main area (no docked main cards): into main;
  - the canvas's right edge (56px) when the right column is empty: into the right column;
  - the canvas's bottom edge (48px): into the bottom row;
  - anywhere else: the card stays floating, as today.
  A translucent outline shows where it will land at the width it will get.
- **Fit (main):** the dropped card keeps its floating width and height. Beside an unsized card it may
  take at most row width − 320 − gap; beside sized cards, the row's free space. It shrinks to fit, not
  below 320px; if it cannot fit, no zone is offered. Neighbours are never resized by a drop.
- **Return to layout** docks the card into main at its current shape, ordered by its x position among
  docked main cards (the screencast case).
- **Arrange menu on every workspace card** (not in writing focus, quick Muse, or the tool drawer),
  one generalised `CardPlacementMenu`: Left half / Right half (first / last in main at half the row
  width), Full width (first in main, unsized), Bottom row, Expand, Side by side (every docked main
  card gets an equal share of one row).

## Out of scope
- Snapping floating cards to each other; saved Desk previews (they read live rects, so they follow).

## Builder's calls
- Zone sizes (25% clamped to 48–140px, 56px right edge, 48px bottom edge) and the 320px minimum match existing `MIN_WIDTH`.
- A short drag of a docked card lands on its slid-over neighbour's edge, so it snaps back (outline shown).
- Return to layout keeps pane order when the card overlaps a docked card (neighbours slide while it floats);
  a lone card spanning main returns unsized. Right-column and bottom cards still return to their old slot.
- The Arrange menu is hidden in the Columns/Rows/Grid tile layouts and at 700px and below.
- Geometry is a pure function (`web/src/dockLayout.ts`) tested with plain rects; the canvas feeds it
  DOM rects.
