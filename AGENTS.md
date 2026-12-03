# Grapher

Grapher plots functions in Cartesian, trigonometric, polar and parametric coordinates, with live sliders and a zoomable graph.

## Decisions

### Expressions (19 Nov)

- No profiles: no profile bar, named graphs, profile icons or profile list. No folders or groups in the expression list. Each tab keeps its own graph.
- Each expression row ends in a chevron menu (Bookmark, eye, colours, Delete), never a × button.
- Saved expressions live in Bookmarks, which start with example groups. Grouping exists only in the Bookmarks list, opened by the bookmark toggle beside ℝ | π (Font Awesome `FaRegBookmark` closed, `FaBookmark` open): groups with one subgroup level, drawn like Map's Favorites. A bookmark is an independent copy that survives deleting its row.

### Bookmarks stay simple (20 Nov)

- Overlaid views and side-by-side compare panels are rejected.
- A folder whose bookmarks, subfolders included, all belong to one view shows that view's icon, and a click shows every bookmark at once (the next click takes them out). A folder that mixes views only opens and closes; its bookmarks go one at a time, each switching to its view.
- While the bookmark list is open the graph shows only the bookmark view: its own view, camera and picked bookmarks, blank until one is picked. Bookmark clicks never change the expressions or their view, and expressions never show there; only Copy to expressions in a bookmark's menu crosses over.
- Ticks mark only the view shown, never a highlighted row. A bookmark saves the sliders and functions it reads.
- Each folder has its own notes in Properties → Notes (Graph | Folder switch).
- Settings → Grapher → Colours orders the palette colours that new rows take.

### Half-typed input (2 Dec)

- A half-typed name never takes a field away or offers a slider: typing `p` on the way to `pi` changes nothing. A row's own fields (range bounds, level step and count) keep the last value until the text reads as one, and stay in place when it does not.
- A wrong field never turns its row into an error: the kernel keeps the row's kind and reports the field as a fault, shown under the fields once the field is left.
- A row's own errors and slider buttons, and those of table cells, wait for a pause in typing or for leaving the input.
- Every field that takes a number takes π (`2pi`, `-π/2`), slider bounds included. `\pi` and other LaTeX spellings of known words read like the words; `\frac` and the rest are refused.
- Range fields, level steps and table cells call the sheet's functions (`f(1)`). A written number (`pi/2`, `1/2`) is a slider row and shows its value.
- A slider bound left with an unreadable text keeps the text, says why and restores the bound it had; focusing a bound without an edit changes nothing.

### Combined views (2 Dec)

- The views are Cartesian, Polar, 3D, Complex and Complex 3D. Parametric curves are Cartesian rows; cylindrical and spherical are coordinates of a 3D row, never views.
- Each 3D row carries its own coordinates (`system`, the letters at its end). They are never guessed from the text; an expression that does not read offers the coordinates it would read in, and the next row starts in those of the last visible expression. This is one view with one set of rows, not overlaid views (still rejected).
- Sheets of the former views are migrated on load (`src/legacyViews.ts`) without changing the picture; keep that path and its tests. `view: parametric|cylindrical|spherical` in code blocks keeps working.

### Flowing fields (2 Dec)

- A flowing field is particles on field lines: curved trails that fade out behind an arrowhead, as fast as the field is strong. Never stiff arrows that drift and pulse in place.
- The ways are traced once per view (2D) or cube (3D); a frame only moves the particles over the kept picture, at the display's frame rate. Never sample the sheet per frame.
- In 3D particles pass behind surfaces and replace the arrows; on the plane the still arrows recede behind them.
