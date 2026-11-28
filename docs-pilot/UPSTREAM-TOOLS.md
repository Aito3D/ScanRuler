<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Upstream MCP tools (live list)

Generated in Phase 0 from a headless Chrome tab running the upstream build 0.11.3 (plugins: mesh-tools, reverse) paired with `scanruler-mcp` 0.6.4: 158 tools. `*` marks a required parameter. Flags: R read-only, W changes the session (one undo step; takes `wait`/`timings`), I returns an image.

Every tool that changes the session also takes `wait` and `timings`, left out below.

## align (4)

| tool | flag | parameters | what |
|---|---|---|---|
| `align_auto` | W | level, detail | Read a coordinate system off the scan and apply it, as Auto-align then Confirm alignment do: the directions most faces are square to and the axis round walls ru |
| `align_clear` | W | detail | Put the part back in the coordinates the scanner delivered it in, with everything measured on it. |
| `align_datum` | W | primary, primaryAxis, secondary, secondaryAxis, origin, keepFree, detail | A 3-2-1 alignment, as the panel’s alignment box sets it up: primary levels the part — a plane (or 3 points, or plane { origin, normal }: a level’s plane from sc |
| `align_symmetry` | W | detail | Settle the part’s pose on its mirror plane and apply it, as Use symmetry then Confirm alignment do: the pose is Auto-align’s, the mirror plane a measured symmet |

## deviation (8)

| tool | flag | parameters | what |
|---|---|---|---|
| `deviation_align` | W | mode, pairs, vertices, searchDistance | Rigid best fit (no scale) of the scan onto the reference part, then the deviation map under it. |
| `deviation_export` | W | side, format, path | The deviation map as a file of readings, for working on it elsewhere: side "scan" (the default) a reading per scan vertex with its signed distance from the refe |
| `deviation_hotspots` | R | tolerance, patches, grain, on | The deviation map read as patches: the vertices past the tolerance gathered into connected regions, the largest and farthest first — where the part is off, how  |
| `deviation_measure` | W |  | Measure the deviation map again under the alignment in hand — after a change of facing limit or search distance, say. |
| `deviation_open_reference` | W | name, units, path* | Open the nominal part the scan is compared with — STEP from CAD, or STL, PLY, OBJ, 3MF or GLB — in place of the one there is; any alignment and map against the  |
| `deviation_set_target` | W | element*, side, facingDeg | Map how far the scan strays from one of its own fitted elements — a plane, cylinder, cone, sphere or torus — instead of from a reference part; null goes back to |
| `deviation_settings` | W | range, maxDistance, bands, tolerance, facingDeg, colormap, on, show | The deviation map’s reading: range (colour scale, ± mm), maxDistance (search distance, mm), bands, tolerance (± mm the statistics count within), facingDeg (a ch |
| `deviation_volume` | R | tolerance, cell, regions, within, kinds | The scan and the reference part compared as solids, on a grid of small cells: each cell inside one and not the other is an error, touching cells a region. |

## dimension (4)

| tool | flag | parameters | what |
|---|---|---|---|
| `dimension_add` | W | refs*, type, anchor, limit, basic, name | Measure between elements, or a size or tolerance of one, as the panel’s dimension box does. |
| `dimension_remove` | W | dimension* | Delete a dimension or tolerance. |
| `dimension_set_basic` | W | dimension*, basic* | The basic angle an angularity tolerance is read against, in degrees, or null to take it off. |
| `dimension_set_limit` | W | dimension*, limit* | Hold a dimension to a limit — a ceiling, or a nominal ± band — or take it off with null. |

## element (7)

| tool | flag | parameters | what |
|---|---|---|---|
| `element_construct` | W | kind*, method*, refs, params, seed, vertices, assumed, orient, name | Construct an element from others and typed-in numbers, as the panel’s creation methods do — point: point-coords, point-centroid, point-midpoint, point-line-plan |
| `element_fit` | W | kind*, at, side, radius, axis, within, mark, rim, sigma, knownDiameter, assumed, orient, extend, name | Fit an element on the scan where the panel would take a click: a plane, sphere, cylinder, cone or torus grows its surface from the place (or places) in at and i |
| `element_fit_marked` | W | kind*, vertices, marked, box, normal, sigma, knownDiameter, assumed, orient, extend, name | Fit a plane, sphere, cylinder, cone or torus to exactly the scan vertices given, with no search for the surface — vertices, or marked: true for the points the l |
| `element_remove` | W | element* | Delete an element — and with it every construction built on it and every dimension on any of them. |
| `element_rename` | W | element*, name* | Give an element another name; dimensions and constructions on it keep pointing at it. |
| `element_set_visible` | W | element, all, visible* | Show or hide one element, or all of them with all: true. |
| `element_unlink` | W | element* | Freeze a constructed element where it stands: its sources give way to coordinates of its own (point-coords, line-coords, plane-coords or circle-coords), so it n |

## export (6)

| tool | flag | parameters | what |
|---|---|---|---|
| `export_cloud` | W | format, path | Every scan vertex with its normal, in the pose it is shown in, as a binary PLY (the default) or an XYZ text file. |
| `export_csv` | W | path | The 2D Measure elements and dimensions as CSV, for a spreadsheet. |
| `export_dxf` | W | path | The 2D sheet as DXF for CAD — millimetres, y up, the origin on the sheet’s alignment, the edges thinned to a sketch’s worth. |
| `export_step` | W | style, path | The measured elements as analytic STEP geometry for CAD — as drawn, extensions and assumed diameters included — and, in a group per section, what was measured o |
| `export_stl` | W | format, path | The scan as a binary STL — or, format 3mf, a 3MF in millimetres with the scan’s own colours — in the pose it is shown in, a datum alignment and a best fit onto  |
| `export_svg` | W | path | The 2D sheet at true scale as SVG — the shown edges and the visible elements, aligned and turned as shown — for a vector editor, a laser or a 1:1 print. |

## flat (15)

| tool | flag | parameters | what |
|---|---|---|---|
| `flat_calibrate` | W | mode*, points*, mm* | Set the image’s scale against a known length, as the Calibrate tool does: distance takes two places a known distance apart, diameter three or more on a circle o |
| `flat_curvature` | R | chains, element, window, straightBelow, tolerance, step | The curvature along detected edges (chains, by number as flat.edges lists them) or along a fitted arc, circle or spline (element) — what the curvature comb draw |
| `flat_detect_edges` | W | sensitivity | Find the edges in the image again at a sensitivity from 0 (only the strongest) to 1 (every faint one) — what the edge methods of flat.fit and the snapping of ev |
| `flat_dimension_add` | W | refs*, type, name | Measure between two 2D elements: flat-dist-point-point (point, point), flat-dist-point-line (point, line), flat-dist-line-line (line, line), flat-angle-line-lin |
| `flat_edges` | R | box, near, reach, minLength, tolerance, limit | The edge chains detected on the sheet, by number — what flat.fit takes as chains. |
| `flat_edit` | W | element, dimension, note, count, name, text, at, visible | Change one thing on the 2D sheet, by id or name: an element, a dimension or a count takes a new name; a note new text or a new place (at, its lower-left corner) |
| `flat_fit` | W | kind*, method, points, chains, box, refs, name, snap, reach | Make a 2D element on the sheet as its tool does — kind point, line, circle, arc or spline, by a method of that kind: point: flat-point-pick (pick), flat-point-m |
| `flat_note_add` | W | text*, at* | Write a text note on the 2D sheet, as the Text tool does — one line, a line break written as " / "; at is its lower-left corner, sheet units. |
| `flat_objects` | R | threshold, dark, minArea, outline, limit | The separate parts on the flatbed image, parted from the background by a grey level (Otsu’s unless threshold is given) and numbered in reading order — what flat |
| `flat_open_image` | W | name, path* | Open a flatbed scan of a part — PNG or JPEG, at the highest optical resolution — on the 2D sheet, in place of the image there was. |
| `flat_profile` | W | object, chains, about, axis, samples, prominence, mark, points | An outline read against a centre (radial, the default: a part seen from above) or along an axis (axial: a part lying on its side, each side apart), and its peak |
| `flat_remove` | W | elements, dimensions, notes, counts | Remove elements, dimensions, notes and counts from the 2D sheet, each by id or name (a note by id) — all of them or none. |
| `flat_render` | RI | frame, width, height, show, path, inline | A picture of the 2D sheet as a PNG, as the sheet lies in its own units — +X right, +Y up, whatever the alignment or turns — with a grid and its values along the |
| `flat_report` | R |  | The 2D Measure report as its Copy button gives it: the image or section, the scale it rests on, the alignment, every element, dimension, count and note. |
| `flat_set_alignment` | W | origin, xAxis, clear | Put the part’s zero point at origin and its X axis through xAxis, as the Align tool’s two clicks do: the report, the panel and the exports then read in that fra |

## guide (1)

| tool | flag | parameters | what |
|---|---|---|---|
| `guide_read` | R | topic, section | How to do a task with ScanRuler: the workflow, the judgement and the traps the tools’ own descriptions do not carry, written for this build — read the guide for |

## history (4)

| tool | flag | parameters | what |
|---|---|---|---|
| `history_checkpoint` | R |  | Mark where the undo history stands, before a run of changes that should stand or fall together: history.restore { checkpoint } later undoes every step made sinc |
| `history_redo` | W | detail | Redo the step undone last. |
| `history_restore` | W | checkpoint*, detail | Undo every step made since history.checkpoint gave this checkpoint, newest first — a run of changes that went wrong in the middle taken back whole. |
| `history_undo` | W | detail | Undo the last step — one of the person’s or one of these commands, each of which is one step. |

## mesh (25)

| tool | flag | parameters | what |
|---|---|---|---|
| `mesh_apply_reduced` | W |  | Make the reduced mesh on hand the edited copy, the panel’s Apply: the tools work on it from here, mesh.use_edited takes it into every workspace, and mesh.inspec |
| `mesh_apply_wrap` | W |  | Make the wrap on hand the edited copy, the panel’s Apply: the tools work on it from here, and mesh.use_edited takes it into every workspace. |
| `mesh_boolean` | W | op*, solids* | Make the mesh and solids one: subtract them from it, add them to it, or intersect (keep what both hold). |
| `mesh_cut` | W | plane*, offset*, keep*, cap | Cut the mesh with a plane and take one side off — the base or table the part stood on, a flat bottom for a print, one half of a part. |
| `mesh_cut_preview` | R | plane*, offset*, keep | What mesh.cut at this plane would do, without cutting: whether the plane has mesh on both sides of it, how many faces it would close flat, how many holes at the |
| `mesh_delete_marked` | W | region* | Delete the surface a region holds — what is not the part: the clamp that held it, the fixture it sat in, a patch of the table. |
| `mesh_densify` | W | maxEdge | Cut the triangles until no edge is longer than maxEdge, the surface unchanged: every new vertex is an edge’s middle, on the facet it was cut from, and the mesh  |
| `mesh_discard_edited` | W |  | Throw the edited copy and the edits waiting on it away: the tools work on the scan in use again. |
| `mesh_export` | W | part*, format, path | A part of the workspace as a binary STL in millimetres — or, format 3mf, a 3MF, which says its units — in the pose the part is shown in — an alignment, and a be |
| `mesh_fill_holes` | W | size, patch, at | Close the holes in the mesh smaller across than size — where the scanner could not see — or, with at, only the one of them whose middle is nearest that point (m |
| `mesh_flip_normals` | W | region | Turn triangles over so they face the other way — every one, or with region those with all three corners in it. |
| `mesh_inspect` | R | pieceSize, holeSize, deviation | What the tools would find on the mesh the workspace works on — the edited copy, or the scan while there is none — without changing it: its vertices, triangles a |
| `mesh_mark` | R | region*, for | Mark a region on the part, as the window, brush and lasso do — in place of whatever is marked — with the tool that is to work on it in hand: delete (orange, the |
| `mesh_mirror` | W | plane*, offset, mode, keep | Reflect the mesh across a plane. |
| `mesh_offset` | W | direction*, distance*, region | Move the surface along its normal by distance: expand (the part grows) or shrink. |
| `mesh_parts` | R |  | What is in the Mesh Tools workspace: the scan (its edits taken into use), the edited copy the tools work on and the edits waiting on it, the reduced mesh and th |
| `mesh_reduce` | W | tolerance, maxTriangles | Reduce the mesh the workspace works on to a light one for CAD, held within tolerance of it — 99.9 % of each side within it, measured both ways, not trusted — an |
| `mesh_remove_islands` | W | size | Delete every connected piece of the mesh smaller across than size — the specks floating off a scan, a patch of the turntable — keeping every larger piece (a bal |
| `mesh_shell` | W | thickness, side, mode | A closed part is hollowed: its outside stays as scanned and an inner wall thickness in from it seals a cavity (where the part is thinner than twice the wall it  |
| `mesh_show` | R | scan, reduced, piece, bodies, deviation | Say what the viewport shows, as the parts list’s eyes do — for a view.render picture of it. |
| `mesh_smooth` | W | size, limit, keepEdges, region | Smooth a scan’s scatter out: each point moved along its normal onto a surface fitted to the scan around it over a patch size across — bumps smaller than size go |
| `mesh_stretch` | W | along*, at, amount*, piece, preview | Cut the mesh across a direction at one place and move everything past the cut out by amount, the cut’s own cross-section extruded across the gap — a spacer leng |
| `mesh_trim` | W | body*, offset, depth, flip, region | Mend a broken part: cut a body — the missing piece modelled in the Reverse engineer workspace to the part’s nominal shape and a few millimetres too long at the  |
| `mesh_use_edited` | W |  | Take the edited copy into use: it becomes the scan every workspace measures, loaded in place of it under everything measured on it — the elements fitted again o |
| `mesh_wrap` | W | gap*, grow, edges, tolerance, preview | One closed skin round the mesh the workspace works on — the edited copy, or the scan — for a mesh that is a mess inside: an assembly exported as one file, chann |

## project (3)

| tool | flag | parameters | what |
|---|---|---|---|
| `project_load` | W | name, discard, path*, saveTo | Open a .scanruler project in place of the session — its models, then every measurement in it, remeasured, each fit as it was saved. |
| `project_rename` | W | name* | Give the project a name — what Save Project saves it under, the stem of every export and the browser tab’s title, kept in the project file. |
| `project_save` | W | path | The session as a .scanruler project file, as Save Project downloads it: the scan, the reference, the image and every measurement, each rebuilt when it is opened |

## report (1)

| tool | flag | parameters | what |
|---|---|---|---|
| `report_get` | R | format, workspace | The measurement report. |

## reverse (51)

| tool | flag | parameters | what |
|---|---|---|---|
| `reverse_body_check` | R | body, before, tinyArea, audit, kinkDeg, stepMm, parallelDeg, shortEdge, limit, tolerance, roundTrip | A body looked over for what will trouble the next feature or the export: valid, closed and solids, volume and area, and the faces and edges to look at — tiny (u |
| `reverse_body_clearance` | R | body*, against | The clearance between a body and others — every other solid body by default: for each, the least distance between the two (gap, mm), or, where they touch or run |
| `reverse_body_compare` | RI | bodies, range, spots, faces, patches, features, patchVertices, tolerance, grain, within, far, feature, picture, at, facingDeg, unfacing, skin, detail, path, inline | How far the scan lies from the bodies — the live deviation map’s reading as a score to iterate on, and where it is off: the scan’s signed distance to the bodies |
| `reverse_body_compare_in_deviation` | W | bodies, ways, tolerance, range, maxDistance | The panel’s Compare in Deviation: the bodies go to the Deviation workspace as its reference part (meshed to a 0.01 mm chord, named "Bodies from Reverse engineer |
| `reverse_body_describe` | R | body, edges, before, where, exclude, limit, fingerprints, sort | A body’s faces and edges, as a feature picks them: each face’s index, kind (plane, cylinder, cone, sphere, torus), area, centroid, normal or axis, radius and di |
| `reverse_body_fillet_read` | R | body*, edges*, shape, stations, reach | The round (or chamfer) the scan has along each of a body’s sharp edges — what a fillet or chamfer there should be — read in cuts of the scan square to the edge  |
| `reverse_body_fillet_try` | R | feature*, radii* | A fillet or a chamfer tried at a list of sizes on the body as it stood before it: nothing after it is rebuilt, nothing is kept, the feature and the bodies stay  |
| `reverse_body_probe` | R | points, rays, bodies | The bodies measured at points and along rays, exactly, with or without a scan — how a part built from a drawing is checked against it: "at y = −60 the width is  |
| `reverse_body_review` | RI | tolerance, bodies, within, places, picture, cell, path, inline | The design loop in one call — after every step that changes the part, from the first feature on: the volume compare and the comparison with the scan (detail "sc |
| `reverse_body_section` | R | plane*, offsets, bodies | The bodies cut at a plane as exact geometry — the kernel’s own section edges, not a fit: a straight is a line, a round’s cut a circle with its true centre and r |
| `reverse_body_set` | W | body*, name, color, visible | Give a body a name and a colour of its own, as its row in the panel does — what a STEP export calls the part and paints it. |
| `reverse_body_volume_compare` | R | bodies, tolerance, cell, regions, within, kinds | The bodies and the scan compared as solids on a grid of small cells: each cell inside one and not the other is an error, touching cells a region — how much mate |
| `reverse_build` | R |  | The bodies built for the features as they stand — the CAD kernel brought up first if it is not, as opening the workspace does, and any build under way waited fo |
| `reverse_build_stop` | W |  | Stop the build the CAD kernel is at — one that does not finish, a step in it running on. |
| `reverse_export_step` | W | bodies, verify, path | The bodies as one STEP file of solids, for CAD — the visible ones by default, as the panel’s Export STEP writes them: each a part of its own, under its name and |
| `reverse_export_stl` | W | bodies, resolution, chord, angleDeg, format, path | The bodies as one binary STL in millimetres — or, format 3mf, a 3MF with each body an object of its own — for printing or for a mesh tool — the visible solid on |
| `reverse_feature_add` | W | feature, features, detail, after | Add a feature at the end of the list (at the rollback bar), as the panel’s box makes it — or, with after, right after a feature further up the list: the part bu |
| `reverse_feature_clear` | W |  | Take every feature out of the list — those below the rollback bar too — as starting the model over, in one undo step (history.undo brings them all back). |
| `reverse_feature_list` | R | feature, detail | The feature list as it stands, in order: each feature’s row — id, name, kind, status (ok, failed with the message, rolled back), its key value and expressions,  |
| `reverse_feature_move` | W | features*, after*, detail | Move features to another place in the list, as dragging their rows would: features, in the order they stand, go to just after the feature named by after (null:  |
| `reverse_feature_refit` | W | feature*, fields, detail | Fit a feature’s numbers to the scan again — after something it is built on moved, or the scan was aligned again: each number made with "fit" this session (a fil |
| `reverse_feature_remove` | W | feature*, detail | Take a feature out of the list, as its row’s delete does. |
| `reverse_feature_rollback` | W | to, after, detail | Put the rollback bar under the first `to` features of the list (0 for none, null for all of them), or right after the feature named by after: the part is built  |
| `reverse_feature_schema` | R | kind, field, def | What reverse.feature.add takes for one kind of feature: the JSON Schema of its fields — the same it is checked against, each small part it holds more than once  |
| `reverse_feature_suppress` | W | kinds, features, on | Leave features out of the build, or build them again: every feature of the kinds given — { kinds: ["fillet", "chamfer"] } is a draft of the part without its rou |
| `reverse_feature_update` | W | feature, set, features, detail | Change a feature as reopening it in the panel does: set holds the fields to change, named as reverse.feature.add takes them for the kind — a sketch’s whole sket |
| `reverse_import_step` | W | name, detail, path* | Bring a STEP file in as bodies of their own, as the panel’s Import STEP does: a body for every solid in the file, in the frame the file was drawn in, named afte |
| `reverse_network_create` | W | name, curves*, fill, snap, fit, detail | Make a Patch network as the panel’s box makes one: curves drawn on the scan, the regions they close filled with B-spline patches fitted to the scan together — n |
| `reverse_network_edit` | W | feature*, set, move, remove, grips, add, unfill, fill, fit, name, snap, detail | Change a Patch network as reopening its box and drawing does, in one undo step, the network built again after. |
| `reverse_network_read` | R | feature*, detail | A Patch network as its box reads it after the last build: status (ok, failed with why, not built, suppressed), line (the box’s status line), counts, closed (a s |
| `reverse_network_suggest_creases` | R | box, strongDeg, weakDeg, limit | The scan’s sharp ridges and folds traced as curves for a Patch network — the box’s Suggest creases: each edge’s fold between the scan’s normals, kept where it f |
| `reverse_note_add` | W | text*, at, body, faces, edges | Pin a note of your own on the part for the person, where you are unsure of something that has a place — through or blind, which face is the datum, wear or desig |
| `reverse_note_list` | R | note, all | The notes pinned on the part — the person’s, what they want done and where, and your own questions (by: "agent") with the person’s answer as reply. |
| `reverse_note_resolve` | W | note*, reply, done | Mark a note handled once you have done what it asks — its pin and its row in the panel go grey, and it leaves the open notes — with reply: a line on what you di |
| `reverse_parameter_add` | W | name, expression, kind, comment, pinned, parameters | A named number for the whole model, as the panel’s Parameters section adds one — "l1" = "12", "d" = "3 mm", "head" = "1.8 * d". |
| `reverse_parameter_list` | R |  | The model’s parameters: name, kind (length mm, angle °, integer, number), the expression, what it comes to, why it has no value if it has none, pinned for one t |
| `reverse_parameter_remove` | W | parameter* | Take a parameter out of the table. |
| `reverse_parameter_rename` | W | parameter*, name* | Rename a parameter, and with it every expression that reads it — the features’ fields, the sketch dimensions and the other parameters. |
| `reverse_parameter_set` | W | parameter, name, expression, kind, comment, pinned | Give a parameter a new expression (or kind, comment, or pinned — marked important, as its row’s star does), as typing it into its row does: every sketch dimensi |
| `reverse_plan_replace` | W | removed*, by*, reason* | A feature removed after failing that another, built, has made needless — a join of a piece no longer there, a round of a blade since rebuilt in one: the verdict |
| `reverse_plan_set` | W | archetype*, regions*, target | Set the plan before the first feature — what you post in the chat for the person, held by the session so the final comparison is judged against it: the archetyp |
| `reverse_plan_tick` | W | region*, feature, skip | Tick a region of the plan (reverse.plan.set) off once it is built — with feature, the one that built it, by id or name — or skip it: skip, why it is left out (" |
| `reverse_plan_update` | W | region*, set* | Change the fields of one region of the plan (reverse.plan.set) and nothing else — its box widened, its route changed, marked inferred: the ticks and every other |
| `reverse_plane_describe` | R | plane*, point | The frame a sketch on a plane takes, before any sketch is made on it: origin (where [0, 0] of the sketch lies), normal (the way an extrude goes, To in front) an |
| `reverse_scan_tube_trace` | R | start*, dir*, both, stepMm, maxLengthMm | Follow a tube through the scan: cut square to it, take the closed loop round the centre (its centre, major and minor diameter), step on from the last centres, a |
| `reverse_section_fit` | R | section*, chains, detail, tolerance, candidates, brief, net, limit, arcs, within, through, skin, facing, closeGaps, minLength, maxLength, closedOnly, maxChains, periodic, plane | A section’s chains cut into the lines and arcs they are, as Fit all chains cuts them for a sketch, without making one: per chain its pieces in order — a line by |
| `reverse_section_outline` | R | section, plane, chain, tolerance, closeGaps, skin, facing, snapDeg, simplifyDeg, maxPoints, within, maxLength | One chain of the scan cut at a plane, thinned to the corners a polyline needs, ready to paste: shape is { kind: "polyline", closed, points } as a sketch’s shape |
| `reverse_section_stack` | R | plane*, offsets*, within, skin, facing, closeGaps, minLength, maxLength, closedOnly, maxChains, detail, tolerance, pieces, axis | The scan cut at several offsets of one plane in one call, each cut summed up and the cuts set side by side — how a pocket, a boss, a slot or a round is read: th |
| `reverse_sketch_candidates` | R | sketch*, net, limit, pieces | A sketch’s pieces read for the design behind them: for each line, arc and circle its evidence, and the relations the pieces come within the net of that the sket |
| `reverse_sketch_edit` | W | sketch*, add, remove, trim, set, name, detail | Change a sketch without handing all of it back, as reopening it in the panel and drawing does: add takes what a sketch takes — fit, project, entities, shapes, c |
| `reverse_thread_read` | R | axis*, standard, band, length, limit, profile | Whether a bore or a boss of the scan carries a thread, and which: the scan’s points in a thin shell about the axis are read for their radius along it, and in th |

## scan (11)

| tool | flag | parameters | what |
|---|---|---|---|
| `scan_draft` | R | pull*, box, nearDeg, patches, minArea, split | The scan’s walls that run near a pull direction — the sides a mould opens along — gathered into patches, each with draftDeg, the angle it leans off the pull: po |
| `scan_fit_surface` | R | vertices, box, normal, model, limit | A patch of the scan measured as a surface — a sloped side, a twisted ruled face, a dome, a saddle — from vertices or a box (normal keeps those facing a way). |
| `scan_heightmap` | RI | box, axis, plane, flip, of, smooth, cell, grid, levels, gap, slopeDeg, picture, path, inline | Where the scan is first met looking along an axis (axis, -z by default: the top surface from above) or square onto a plane (plane: an element, "XY", "YZ", "XZ", |
| `scan_nearest` | R | at* | Where a place lands on the scan: the vertex (a point snaps to the nearest), its coordinates and outward normal, a triangle it is a corner of, and how far it lie |
| `scan_open` | W | name, units, discard, path*, saveTo | Open a mesh as the scan to measure — STL, PLY, OBJ, 3MF or GLB, or a STEP part cut into triangles — in place of the one there is; everything measured on the old |
| `scan_outline` | R | axis, plane, flip, box, tolerance, loops | The scan’s outline seen along an axis, or square onto a plane, read as a sketch would draw it: a flange’s plan, a bezel’s opening, a gasket’s shape — each loop  |
| `scan_pattern` | R | axis*, at, radius, maxCount, instances | Rotational repeats about an axis — a fan's blades, a flange's holes, a wheel's spokes, a gear's teeth — counted from the scan: it is cut square to the axis at e |
| `scan_qa` | R | axis | One call before modelling, to know what the scan will and will not give. |
| `scan_query` | R | box, near, normal, limit, mark, fields | The scan’s vertices inside a box, or within a radius of a point (near), with their outward normals — the points on a face, to measure a dimension or a draft off |
| `scan_scale` | W | factor, references, dryRun | Scale the scan to its true size — a photogrammetry scan (Meshroom, say) has no size of its own, and session.state says noTrueSize when one looks like it. |
| `scan_segment` | R | kind, box, minArea, maxRms, maxDeg, limit, symmetric, mark, list | The scan’s planar regions, found all at once: grown from the flattest places outward within maxDeg (15°) and maxRms (0.05 mm), those smaller than minArea given  |

## scanruler (7)

| tool | flag | parameters | what |
|---|---|---|---|
| `scanruler_status` | R |  | Whether a ScanRuler page is connected to this agent, which version and plugins it has, whether its tab is hidden (page.hidden), and — when none is — how the use |
| `scanruler_open` | W |  | Open ScanRuler in the user’s default browser, paired with this server, and wait for the page to connect — for when scanruler_status says none is. |
| `scanruler_wait` | R | for, job, timeoutSeconds | Wait until a ScanRuler page is connected (for: "page", the default), or until it is also done with what it is busy with and every change still running has finis |
| `scanruler_write` | W | path*, text* | Write a text file — a report, notes, a table of readings — next to the scan, as UTF-8: .md, .txt, .csv, .json only, and only inside the folder this server last  |
| `scanruler_files` | R | path | The files in the folder this server last opened a scan or a project from, or saved one into — kept when the server restarts — or in a folder under it (path): ea |
| `scanruler_read` | R | path*, offset, limit | A text file read part by part: .md, .txt, .csv, .json, .jsonl, in the folder this server last opened a scan or a project from, or saved one into, in a folder un |
| `scanruler_batch` | W | calls, file, stopOnError, rollback, build | Run several of the ScanRuler tools in one call, in order, each with its own arguments — a run of scan_nearest, element_fit or section_get calls, say. |

## section (3)

| tool | flag | parameters | what |
|---|---|---|---|
| `section_cut` | W | across*, offset, name, kind, play, tolerance, smoothDeg, extrude | Cut the scan with a plane and keep the cut as a section, put on the 2D sheet. |
| `section_get` | R | section*, chains, space, limit, skin, facing | A section’s cut as polylines: each chain’s points in order — [u, v] mm on the sheet, what flat.fit and a sketch on the section take, or with space "world" or "b |
| `section_render` | RI | section, plane, offsets, up, frame, tolerance, layers, width, height, path, inline | A picture of a section as a PNG, for checking a slice against what was built on it: the scan’s cut as points on the sheet ([u, v] mm, +u right, +v up), a mm gri |

## session (3)

| tool | flag | parameters | what |
|---|---|---|---|
| `session_recent` | R | job, limit | What became of the commands an agent’s server ran under its jobs — each change and each batch is one, and the server names it — newest first: the job, the comma |
| `session_reset` | W | discard, saveTo | Close the scan, the reference part and the 2D image, and with them every measurement and the project’s name, as opening an empty project does. |
| `session_state` | R |  | The whole session as JSON: the app and its plugins, the project (name, unsaved, holds), the workspace on screen, busy, the scan (file, units, counts, bounding b |

## thickness (2)

| tool | flag | parameters | what |
|---|---|---|---|
| `thickness_measure` | W | method, maxThickness, coneRays, coneAngleDeg, normalDeviationDeg | Measure the wall thickness at every point of the scan, as the Wall Thickness workspace’s Measure button does, with the search settings given or those in hand. |
| `thickness_settings` | W | method, maxThickness, coneRays, coneAngleDeg, normalDeviationDeg, low, high, bands, limit | The search settings (method, maxThickness, coneRays, coneAngleDeg, normalDeviationDeg — they take effect at the next thickness.measure) and the reading: low and |

## view (2)

| tool | flag | parameters | what |
|---|---|---|---|
| `view_render` | RI | width, height, view, views, fit, show, frame, section, path, inline | A picture of the 3D view as a PNG — what the viewport shows, without the HTML labels (dimension values, names). |
| `view_set` | R | view, fit, show, frame, section | Turn the 3D view to a standard view and/or fit everything shown — with neither, it fits — or frame a box or a place; the zoom a frame leaves stays for what come |

## workspace (1)

| tool | flag | parameters | what |
|---|---|---|---|
| `workspace_set` | W | workspace* | Put a workspace on screen: measure (fitting elements and dimensions), deviation (scan against a reference part or an element), thickness (wall thickness), flat  |
