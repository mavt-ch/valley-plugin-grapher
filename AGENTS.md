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
