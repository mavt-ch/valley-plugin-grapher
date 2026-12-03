//! 3D sheets for an orbiting camera. The visible world is the cube [-range, range]³; surfaces are sampled on a
//! grid over their two free axes and clipped to the cube, space curves are clipped segment by segment, and
//! everything is projected orthographically, shaded by its normal and returned back to front so the canvas only
//! has to fill in order. The frame (box, floor grid, axes, tick labels) comes first in the same stream.
//!
//! The complex 3D sheet uses the same frame with the complex plane as the floor: `w = f(z)` rises to |f(z)| and
//! each cell is coloured by arg f(z). Surfaces in cylindrical or spherical coordinates are sampled over their two parameter
//! coordinates, converted to (x, y, z) and clipped to the cube on all three axes; parametric surfaces likewise over u and v.
//!
//! An implicit surface F(x, y, z) = 0 is extracted from a grid over the cube by surface nets, the dual form of marching
//! cubes: each grid cell the surface passes through gets one vertex (the mean of the zero crossings on its edges) and
//! each grid edge with a sign change one quad joining the four cells around it, so the mesh has about one quad per
//! cell it crosses. The grid reaches one cell beyond the cube and the quads are clipped to it. The mesh is kept with the
//! sheet for the cube it was extracted in: orbiting only projects it again, zooming extracts it anew.
//!
//! A vector field F(x, y, z) is drawn as one arrow at the centre of each cell of a 7 × 7 × 7 lattice over the cube
//! (343 arrows, so orbiting stays as cheap as one surface); its length is the cell's edge times the magnitude relative
//! to the 90th percentile of the magnitudes in the cube, capped at eight tenths of the edge, so it stays inside its
//! cell. An arrow record holds its tail and head on screen and the relative magnitude; the canvas draws the head.
//!
//! A tangent plane is a square patch of the plane centred on its point of contact, its edge a fixed share of the cube's
//! (whatever the slope, since its sides run along the plane), cut into cells, clipped to the cube and shaded like a
//! surface; the point and the normal (−gx, −gy, 1), scaled to a fixed share of the cube, are drawn on it.
//!
//! A double or triple integral is drawn as the solid it runs over: x over its interval, y between its two bounds at that
//! x and z between its two bounds at that (x, y), on a 32 × 32 grid (in the sheet's own coordinates, then converted to x, y and z). The top and the bottom are sampled surfaces and the
//! four sides are strips between them; every face is clipped to the cube and shaded like a surface, so the solid is
//! ordered back to front with whatever else the sheet draws. Its edges are drawn as curves so the faces read apart.
//!
//! A flowing vector field adds the ways of particles that run along it in real time, traced once per cube and kept while
//! orbiting. Each of their points says how near it is and whether a face lies in front of it, read from a coarse depth
//! buffer of the frame's faces, so the canvas can move the particles over the finished frame and still hide them.
//!
//! Records: `[kind, row or axis, shade or value, count]`, then `count` screen points `[x, y]`.

use std::f64::consts::TAU;

use crate::complex::{self, C64, CExpr, CUserFn};
use crate::eval::{Expr, UserFn, eval};
use std::collections::HashMap;

use crate::sample::{STREAM_CAP, STREAM_LEAST, STREAM_SPEED, level_values, nice, percentile, scatter, stream};
use crate::sheet::{Axis3, Face, Height, Levels, Mesh, Plot, Sheet, Span, Streams, System, T, X, Y, Z};

pub const POLYGON: f64 = 0.0;
pub const SEGMENT: f64 = 1.0;
pub const POINT: f64 = 2.0;
/// A domain-coloured cell: the value is `32 · shade` rounded, plus the hue in [0, 1).
pub const HUE_POLYGON: f64 = 3.0;
/// An arrow of a vector field: tail and head, with the magnitude relative to the field's reference as the value.
pub const ARROW: f64 = 4.0;
/// A piece of a level curve on the floor of the cube under a surface z = f(x, y), with its level as the value.
pub const CONTOUR: f64 = 5.0;
/// A single vector, such as the normal of a tangent plane: tail and head, drawn bolder than a field's arrows.
pub const VECTOR: f64 = 6.0;
/// The way of one particle of a flowing vector field, after every item: the value is its own start in the cycle, and each
/// point is two pairs, its place on screen and then the relative magnitude and its nearness in (0, 1], negative behind a face.
pub const STREAM: f64 = 7.0;
pub const BOX: f64 = 10.0;
pub const GRID: f64 = 11.0;
pub const GRID_MAJOR: f64 = 12.0;
pub const AXIS: f64 = 13.0;
pub const TICK: f64 = 14.0;
pub const AXIS_NAME: f64 = 15.0;

/// Grid cells per surface axis.
const CELLS: usize = 64;
/// Grid cells per axis of the cube for an implicit surface (see `implicit_mesh` and the timings in the lane notes).
const IMPLICIT_CELLS: usize = 40;
/// Arrows per axis of a 3D vector field (see the module notes).
const FIELD_CELLS: usize = 7;
/// The share of a lattice cell's edge the longest arrow spans.
const FIELD_REACH: f64 = 0.8;
/// Streams per axis of a flowing 3D field, and the edge of a cell of the depth buffer that hides them, in pixels.
const STREAM_CELLS: usize = 8;
/// Cells a particle crosses in a second at the reference magnitude: larger cells than the plane's, and it is seen from afar.
const SPACE_SPEED: f64 = 1.35 * STREAM_SPEED;
const DEPTH_CELL: f64 = 3.0;
/// Half the edge of a tangent plane's square patch and the length of its normal, as shares of the cube's half edge, so
/// both keep their size on screen while zooming.
const PATCH: f64 = 0.35;
const NORMAL_LENGTH: f64 = 0.4;
/// Cells per edge of the patch, so it interleaves with the surface it touches when ordered back to front.
const PATCH_CELLS: usize = 12;
/// Cells per side of the solid of a double or triple integral: 6 · 32² faces at most, about as many as one surface, and
/// a full turn of an angle in steps of 11.25°.
const SOLID_CELLS: usize = 32;
/// Light direction in camera space (right, up, toward the viewer), normalized at use.
const LIGHT: [f64; 3] = [-0.35, 0.55, 1.0];

#[derive(Clone, Copy, Debug)]
pub struct Camera {
    pub width: f64,
    pub height: f64,
    /// Rotation about the z-axis.
    pub yaw: f64,
    /// Elevation above the xy-plane.
    pub pitch: f64,
    /// Half the edge of the visible cube.
    pub range: f64,
}

impl Camera {
    fn valid(&self) -> bool {
        self.width > 0.0 && self.height > 0.0 && self.range > 0.0 && [self.width, self.height, self.yaw, self.pitch, self.range].iter().all(|v| v.is_finite())
    }
}

type Vec3 = [f64; 3];

fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn normalize(a: Vec3) -> Option<Vec3> {
    let length = dot(a, a).sqrt();
    (length > 0.0 && length.is_finite()).then(|| [a[0] / length, a[1] / length, a[2] / length])
}

struct Projector {
    cx: f64,
    cy: f64,
    scale: f64,
    cos_yaw: f64,
    sin_yaw: f64,
    cos_pitch: f64,
    sin_pitch: f64,
}

impl Projector {
    fn new(camera: &Camera) -> Self {
        Self {
            cx: camera.width / 2.0,
            cy: camera.height / 2.0,
            // The cube's projected extent stays below √3 · range; keep a margin for the axis names.
            scale: camera.width.min(camera.height) * 0.29 / camera.range,
            cos_yaw: camera.yaw.cos(),
            sin_yaw: camera.yaw.sin(),
            cos_pitch: camera.pitch.cos(),
            sin_pitch: camera.pitch.sin(),
        }
    }

    /// Camera-space coordinates: right, up and toward the viewer.
    fn view(&self, p: Vec3) -> Vec3 {
        let x = p[0] * self.cos_yaw - p[1] * self.sin_yaw;
        let y = p[0] * self.sin_yaw + p[1] * self.cos_yaw;
        [x, y * self.sin_pitch + p[2] * self.cos_pitch, -y * self.cos_pitch + p[2] * self.sin_pitch]
    }

    /// Screen x, screen y and depth (larger is nearer).
    fn screen(&self, p: Vec3) -> (f64, f64, f64) {
        let v = self.view(p);
        (self.cx + self.scale * v[0], self.cy - self.scale * v[1], v[2])
    }
}

struct Item {
    kind: f64,
    row: f64,
    shade: f64,
    depth: f64,
    /// Screen x, screen y and depth.
    points: Vec<(f64, f64, f64)>,
}

#[derive(Default)]
struct Records(Vec<f64>);

impl Records {
    fn push(&mut self, kind: f64, row: f64, value: f64, points: &[(f64, f64)]) {
        self.0.extend([kind, row, value, points.len() as f64]);
        for (x, y) in points {
            self.0.extend([*x, *y]);
        }
    }
}

/// Keeps the part of a polygon on one side of `p[axis] = limit` (Sutherland–Hodgman for one plane).
fn clip(polygon: &[Vec3], axis: usize, limit: f64, upper: bool) -> Vec<Vec3> {
    let inside = |p: &Vec3| if upper { p[axis] <= limit } else { p[axis] >= limit };
    let mut out = Vec::with_capacity(polygon.len() + 2);
    for (i, a) in polygon.iter().enumerate() {
        let b = polygon[(i + 1) % polygon.len()];
        if inside(a) {
            out.push(*a);
        }
        if inside(a) != inside(&b) {
            out.push(lerp(*a, b, (limit - a[axis]) / (b[axis] - a[axis])));
        }
    }
    out
}

/// The part of a polygon inside the cube [-range, range] along each of `axes`.
fn clip_cube(polygon: &[Vec3], axes: &[usize], range: f64) -> Vec<Vec3> {
    axes.iter().fold(polygon.to_vec(), |polygon, axis| clip(&clip(&polygon, *axis, range, true), *axis, -range, false))
}

/// The part of a segment inside the cube (Liang–Barsky).
fn clip_segment(a: Vec3, b: Vec3, range: f64) -> Option<(Vec3, Vec3)> {
    let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
    for k in 0..3 {
        let d = b[k] - a[k];
        for (p, q) in [(-d, a[k] + range), (d, range - a[k])] {
            if p == 0.0 {
                if q < 0.0 {
                    return None;
                }
                continue;
            }
            let t = q / p;
            if p < 0.0 {
                if t > t1 {
                    return None;
                }
                t0 = t0.max(t);
            } else {
                if t < t0 {
                    return None;
                }
                t1 = t1.min(t);
            }
        }
    }
    Some((lerp(a, b, t0), lerp(a, b, t1)))
}

/// How closely a sign change is looked at before it counts as a jump.
const JUMP_HALVINGS: usize = 16;

/// The corner pairs of the twelve edges of a grid cell; corner `c` sits at +1 along x, y, z for bits 0, 1, 2.
const CELL_EDGES: [(usize, usize); 12] = [(0, 1), (2, 3), (4, 5), (6, 7), (0, 2), (1, 3), (4, 6), (5, 7), (0, 4), (1, 5), (2, 6), (3, 7)];

/// Whether a sign change between two points is a zero rather than a jump: halving the interval around it brings the
/// values at its ends closer together.
fn continuous(value: &mut impl FnMut(Vec3) -> f64, mut a: (Vec3, f64), mut b: (Vec3, f64)) -> bool {
    let apart = (a.1 - b.1).abs();
    for _ in 0..JUMP_HALVINGS {
        let middle = lerp(a.0, b.0, 0.5);
        let found = value(middle);
        if !found.is_finite() {
            return false;
        }
        if (found < 0.0) == (a.1 < 0.0) { a = (middle, found) } else { b = (middle, found) }
        if (a.1 - b.1).abs() <= apart * 0.5 {
            return true;
        }
    }
    false
}

/// The zero set of `field` inside the cube [-range, range]³ as quads in world coordinates with their normals.
fn implicit_mesh(env: &mut [f64], functions: &[UserFn], field: &Expr, range: f64) -> Vec<Face> {
    let step = 2.0 * range / IMPLICIT_CELLS as f64;
    // One cell beyond the cube on every side, so the surface reaches the faces before it is clipped to them.
    let cells = IMPLICIT_CELLS + 2;
    let points = cells + 1;
    let at = |i: usize| -range - step + step * i as f64;
    let mut value = |p: Vec3| {
        (env[X], env[Y], env[Z]) = (p[0], p[1], p[2]);
        eval(field, env, functions)
    };
    let mut grid = Vec::with_capacity(points * points * points);
    for k in 0..points {
        for j in 0..points {
            for i in 0..points {
                grid.push(value([at(i), at(j), at(k)]));
            }
        }
    }
    let point = |i: usize, j: usize, k: usize| (k * points + j) * points + i;
    let negative = |v: f64| v < 0.0;
    // The vertex of each cell the surface passes through, by index into `vertices`.
    let mut vertex_of = vec![u32::MAX; cells * cells * cells];
    let mut vertices: Vec<Vec3> = Vec::new();
    for k in 0..cells {
        for j in 0..cells {
            for i in 0..cells {
                let corner = |c: usize| {
                    let (a, b, d) = (i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
                    ([at(a), at(b), at(d)], grid[point(a, b, d)])
                };
                let corners: [(Vec3, f64); 8] = std::array::from_fn(corner);
                if corners.iter().any(|c| !c.1.is_finite()) {
                    continue;
                }
                let below = corners.iter().filter(|c| negative(c.1)).count();
                if below == 0 || below == 8 {
                    continue;
                }
                let mut sum = [0.0; 3];
                let mut count = 0.0;
                for (a, b) in CELL_EDGES {
                    let ((pa, va), (pb, vb)) = (corners[a], corners[b]);
                    if negative(va) == negative(vb) {
                        continue;
                    }
                    let crossing = lerp(pa, pb, va / (va - vb));
                    // A jump, such as an angle's from 2π back to 0, keeps its size however closely it is looked at.
                    if !continuous(&mut value, (pa, va), (pb, vb)) {
                        continue;
                    }
                    // At a pole |F| grows towards the crossing instead of vanishing there.
                    if value(crossing).abs() > va.abs() + vb.abs() {
                        continue;
                    }
                    sum = [sum[0] + crossing[0], sum[1] + crossing[1], sum[2] + crossing[2]];
                    count += 1.0;
                }
                if count > 0.0 {
                    vertex_of[(k * cells + j) * cells + i] = vertices.len() as u32;
                    vertices.push([sum[0] / count, sum[1] / count, sum[2] / count]);
                }
            }
        }
    }
    let cell = |c: [usize; 3]| vertex_of[(c[2] * cells + c[1]) * cells + c[0]];
    let mut polygons = Vec::new();
    for axis in 0..3 {
        let (b, c) = ((axis + 1) % 3, (axis + 2) % 3);
        for k in 0..points {
            for j in 0..points {
                for i in 0..points {
                    let p = [i, j, k];
                    // The edge from p one step along `axis`, with a cell on each of its four sides.
                    if p[axis] >= cells || p[b] == 0 || p[b] >= cells || p[c] == 0 || p[c] >= cells {
                        continue;
                    }
                    let mut q = p;
                    q[axis] += 1;
                    let (va, vb) = (grid[point(p[0], p[1], p[2])], grid[point(q[0], q[1], q[2])]);
                    if !va.is_finite() || !vb.is_finite() || negative(va) == negative(vb) {
                        continue;
                    }
                    let around = [(1, 1), (0, 1), (0, 0), (1, 0)].map(|(db, dc)| {
                        let mut n = p;
                        n[b] -= db;
                        n[c] -= dc;
                        cell(n)
                    });
                    if around.contains(&u32::MAX) {
                        continue;
                    }
                    let quad = around.map(|index| vertices[index as usize]);
                    let clipped = clip_cube(&quad, &[0, 1, 2], range);
                    if clipped.len() >= 3 {
                        polygons.push((clipped, normalize(cross(sub(quad[2], quad[0]), sub(quad[3], quad[1])))));
                    }
                }
            }
        }
    }
    polygons
}

struct Scene<'a> {
    camera: Camera,
    projector: Projector,
    env: &'a mut [f64],
    functions: &'a [UserFn],
    cenv: &'a mut [C64],
    cfunctions: &'a [CUserFn],
    meshes: &'a mut HashMap<usize, Mesh>,
    streams: &'a mut HashMap<usize, Streams>,
    items: Vec<Item>,
}

impl Scene<'_> {
    fn surface(&mut self, row: f64, expr: &Expr, axis: Axis3, floor: Option<Levels>) {
        let range = self.camera.range;
        // The two grid axes as (env slot, coordinate index), then the coordinate the expression gives.
        let (u, v, w) = match axis {
            Axis3::Z => ((X, 0), (Y, 1), 2),
            Axis3::X => ((Y, 1), (Z, 2), 0),
            Axis3::Y => ((X, 0), (Z, 2), 1),
        };
        let at = |i: usize| -range + 2.0 * range * i as f64 / CELLS as f64;
        let stride = CELLS + 1;
        let mut grid = vec![[0.0; 3]; stride * stride];
        for j in 0..=CELLS {
            for i in 0..=CELLS {
                let mut p = [0.0; 3];
                p[u.1] = at(i);
                p[v.1] = at(j);
                self.env[u.0] = p[u.1];
                self.env[v.0] = p[v.1];
                p[w] = eval(expr, self.env, self.functions);
                grid[j * stride + i] = p;
            }
        }
        self.mesh(row, &grid, &[w], None);
        if let (Axis3::Z, Some(levels)) = (axis, floor) {
            self.floor_contours(row, &grid, levels);
        }
    }

    /// The level curves of a surface z = f(x, y) sampled on `grid`, by marching squares, drawn on the floor of the cube
    /// (z = −range) for the levels the surface takes inside the cube.
    fn floor_contours(&mut self, row: f64, grid: &[Vec3], levels: Levels) {
        let range = self.camera.range;
        let stride = CELLS + 1;
        let mut values: Vec<f64> = grid.iter().map(|p| p[2]).filter(|z| z.is_finite() && z.abs() <= range).collect();
        for level in level_values(&mut values, levels) {
            for j in 0..CELLS {
                for i in 0..CELLS {
                    // Corners counter-clockwise from (i, j); edge `e` runs from corner `e` to corner `e + 1`.
                    let corners = [grid[j * stride + i], grid[j * stride + i + 1], grid[(j + 1) * stride + i + 1], grid[(j + 1) * stride + i]];
                    if corners.iter().any(|p| !p[2].is_finite()) {
                        continue;
                    }
                    let above: [bool; 4] = corners.map(|p| p[2] > level);
                    let crossing = |e: usize| {
                        let (a, b) = (corners[e], corners[(e + 1) % 4]);
                        let t = (level - a[2]) / (b[2] - a[2]);
                        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -range]
                    };
                    let edges: Vec<usize> = (0..4).filter(|e| above[*e] != above[(e + 1) % 4]).collect();
                    let pairs: Vec<(usize, usize)> = match edges.as_slice() {
                        [a, b] => vec![(*a, *b)],
                        // A saddle: where the mean of the corners lies on corner 0's side, corners 0 and 2 join across the
                        // centre and the level cuts off corners 1 and 3; otherwise corners 0 and 2.
                        [_, _, _, _] => {
                            if (corners.iter().map(|p| p[2]).sum::<f64>() / 4.0 > level) == above[0] { vec![(0, 1), (2, 3)] } else { vec![(3, 0), (1, 2)] }
                        }
                        _ => Vec::new(),
                    };
                    for (a, b) in pairs {
                        self.push(CONTOUR, row, level, &[crossing(a), crossing(b)]);
                    }
                }
            }
        }
    }

    /// The points of a surface sampled on a (CELLS + 1)² grid over `u` × `v`; `point` maps parameter values to (x, y, z).
    fn sample_grid(&mut self, u: (f64, f64), v: (f64, f64), point: impl Fn(&mut Self, f64, f64) -> Vec3) -> Vec<Vec3> {
        let stride = CELLS + 1;
        let mut grid = Vec::with_capacity(stride * stride);
        for j in 0..=CELLS {
            let b = v.0 + (v.1 - v.0) * j as f64 / CELLS as f64;
            for i in 0..=CELLS {
                let a = u.0 + (u.1 - u.0) * i as f64 / CELLS as f64;
                grid.push(point(self, a, b));
            }
        }
        grid
    }

    /// A surface in curvilinear coordinates: `given` as a function of the coordinates `u` and `v`. Angles keep their
    /// range; radii and heights are cut to the part of their range that can reach into the cube.
    fn coord_surface(&mut self, row: f64, expr: &Expr, system: System, given: usize, u: Span, v: Span) {
        let range = self.camera.range;
        let reach = |span: Span| -> (f64, f64) {
            if system.is_angle(span.coord) {
                return (span.from, span.to);
            }
            let limit = system.reach(span.coord) * range;
            (span.from.clamp(-limit, limit), span.to.clamp(-limit, limit))
        };
        let (a, b) = (reach(u), reach(v));
        if a.0 == a.1 || b.0 == b.1 {
            return;
        }
        let slots = system.slots();
        let grid = self.sample_grid(a, b, |scene, first, second| {
            let mut c = [0.0; 3];
            c[u.coord] = first;
            c[v.coord] = second;
            scene.env[slots[u.coord]] = first;
            scene.env[slots[v.coord]] = second;
            c[given] = eval(expr, scene.env, scene.functions);
            system.cartesian(c)
        });
        self.mesh(row, &grid, &[0, 1, 2], None);
    }

    /// `(x(u, v), y(u, v), z(u, v))` over the rectangle `u` × `v` of parameter values, clipped to the cube on every axis.
    fn param_surface(&mut self, row: f64, (x, y, z): (&Expr, &Expr, &Expr), u: (f64, f64), v: (f64, f64), slots: [usize; 2], system: Option<System>) {
        let grid = self.sample_grid(u, v, |scene, a, b| {
            scene.env[slots[0]] = a;
            scene.env[slots[1]] = b;
            let point = [eval(x, scene.env, scene.functions), eval(y, scene.env, scene.functions), eval(z, scene.env, scene.functions)];
            system.map_or(point, |system| system.cartesian(point))
        });
        self.mesh(row, &grid, &[0, 1, 2], None);
    }

    /// `F(x, y, z) = 0`: the row's mesh for this cube, extracted once and projected on every frame.
    fn implicit(&mut self, row: usize, field: &Expr) {
        let range = self.camera.range;
        let mesh = match self.meshes.remove(&row) {
            Some(mesh) if mesh.range == range => mesh,
            _ => Mesh { range, polygons: implicit_mesh(self.env, self.functions, field, range) },
        };
        for (polygon, normal) in &mesh.polygons {
            let shade = self.shade(*normal);
            self.push(POLYGON, row as f64, shade, polygon);
        }
        self.meshes.insert(row, mesh);
    }

    /// The brightness of a face by its normal, lit from the upper left front; either side faces the light alike.
    fn shade(&self, normal: Option<Vec3>) -> f64 {
        let light = normalize(LIGHT).unwrap_or([0.0, 0.0, 1.0]);
        normal.map_or(0.6, |n| 0.3 + 0.7 * dot(normalize(self.projector.view(n)).unwrap_or(n), light).abs())
    }

    /// `w = f(z)` over the complex plane, one hue per cell from arg of `hue` at the cell's centre.
    fn complex_surface(&mut self, row: f64, expr: &CExpr, hue: &CExpr, height: Height) {
        let range = self.camera.range;
        let at = |i: f64| -range + 2.0 * range * i / CELLS as f64;
        let stride = CELLS + 1;
        let mut grid = vec![[0.0; 3]; stride * stride];
        let value = |scene: &mut Self, x: f64, y: f64, expr: &CExpr| -> C64 {
            scene.cenv[Z] = C64::new(x, y);
            scene.cenv[X] = C64::real(x);
            scene.cenv[Y] = C64::real(y);
            complex::eval(expr, scene.cenv, scene.cfunctions)
        };
        for j in 0..=CELLS {
            for i in 0..=CELLS {
                let (x, y) = (at(i as f64), at(j as f64));
                let w = value(self, x, y, expr);
                let h = match height {
                    Height::Modulus => w.abs(),
                    Height::Real if w.is_real() => w.re,
                    Height::Real => f64::NAN,
                };
                grid[j * stride + i] = [x, y, h];
            }
        }
        let mut hues = vec![0.0; CELLS * CELLS];
        for j in 0..CELLS {
            for i in 0..CELLS {
                let w = value(self, at(i as f64 + 0.5), at(j as f64 + 0.5), hue);
                let turn = (w.arg() / TAU).rem_euclid(1.0);
                hues[j * CELLS + i] = if turn.is_finite() { turn.min(0.999) } else { 0.0 };
            }
        }
        self.mesh(row, &grid, &[2], Some(&hues));
    }

    /// The cells of a sampled grid, clipped to the cube along `axes` and shaded by their normal: the coordinate a
    /// graph surface gives, or all three for a surface whose grid is not the floor. With `hues`, cells are
    /// domain-coloured records.
    fn mesh(&mut self, row: f64, grid: &[Vec3], axes: &[usize], hues: Option<&[f64]>) {
        let range = self.camera.range;
        let stride = CELLS + 1;
        for j in 0..CELLS {
            for i in 0..CELLS {
                let quad = [grid[j * stride + i], grid[j * stride + i + 1], grid[(j + 1) * stride + i + 1], grid[(j + 1) * stride + i]];
                if quad.iter().any(|p| p.iter().any(|value| !value.is_finite())) {
                    continue;
                }
                // A cell reaching through the whole cube straddles an asymptote, not a surface.
                if axes.iter().any(|w| quad.iter().any(|p| p[*w] > range) && quad.iter().any(|p| p[*w] < -range)) {
                    continue;
                }
                let clipped = clip_cube(&quad, axes, range);
                if clipped.len() < 3 {
                    continue;
                }
                let shade = self.shade(normalize(cross(sub(quad[2], quad[0]), sub(quad[3], quad[1]))));
                match hues {
                    Some(hues) => self.push(HUE_POLYGON, row, (shade * 32.0).round() + hues[j * CELLS + i], &clipped),
                    None => self.push(POLYGON, row, shade, &clipped),
                }
            }
        }
    }

    fn curve(&mut self, row: f64, (x, y, z): (&Expr, &Expr, &Expr), from: f64, to: f64, system: Option<System>) {
        let span = to - from;
        if !span.is_finite() || span == 0.0 {
            return;
        }
        let n = ((span.abs() / TAU) * 360.0).ceil().clamp(64.0, 6000.0) as usize;
        let mut previous: Option<Vec3> = None;
        for k in 0..=n {
            self.env[T] = from + span * (k as f64 / n as f64);
            let p = [eval(x, self.env, self.functions), eval(y, self.env, self.functions), eval(z, self.env, self.functions)];
            let p = system.map_or(p, |system| system.cartesian(p));
            let finite = p.iter().all(|v| v.is_finite());
            if let (Some(a), true) = (previous, finite)
                && let Some((a, b)) = clip_segment(a, p, self.camera.range)
            {
                self.push(SEGMENT, row, 1.0, &[a, b]);
            }
            previous = finite.then_some(p);
        }
    }

    /// `F(x, y, z) = (P, Q, R)`: one centred arrow per lattice cell, scaled to the field's magnitudes in the cube.
    fn field(&mut self, row: usize, (p, q, r): (&Expr, &Expr, &Expr), flow: bool) {
        let range = self.camera.range;
        let edge = 2.0 * range / FIELD_CELLS as f64;
        let at = |i: usize| -range + edge * (i as f64 + 0.5);
        let mut arrows = Vec::with_capacity(FIELD_CELLS.pow(3));
        for k in 0..FIELD_CELLS {
            for j in 0..FIELD_CELLS {
                for i in 0..FIELD_CELLS {
                    let point = [at(i), at(j), at(k)];
                    (self.env[X], self.env[Y], self.env[Z]) = (point[0], point[1], point[2]);
                    let value = [eval(p, self.env, self.functions), eval(q, self.env, self.functions), eval(r, self.env, self.functions)];
                    let magnitude = dot(value, value).sqrt();
                    if magnitude.is_finite() && magnitude > 0.0 {
                        arrows.push((point, value.map(|v| v / magnitude), magnitude));
                    }
                }
            }
        }
        let mut magnitudes: Vec<f64> = arrows.iter().map(|arrow| arrow.2).collect();
        let Some(reference) = percentile(&mut magnitudes, 0.9) else { return };
        for (point, unit, magnitude) in arrows {
            let relative = (magnitude / reference).min(1.0);
            let half = 0.5 * FIELD_REACH * edge * relative;
            let reach = unit.map(|v| v * half);
            self.push(ARROW, row as f64, relative, &[sub(point, reach), [point[0] + reach[0], point[1] + reach[1], point[2] + reach[2]]]);
        }
        if !flow || self.streams.get(&row).is_some_and(|streams| streams.range == range) {
            return;
        }
        let edge = 2.0 * range / STREAM_CELLS as f64;
        let mut ways = Vec::with_capacity(STREAM_CELLS.pow(3));
        for index in 0..STREAM_CELLS.pow(3) {
            let cell = [index % STREAM_CELLS, index / STREAM_CELLS % STREAM_CELLS, index / STREAM_CELLS.pow(2)];
            let chance = |salt: i64| scatter(&[row as i64, index as i64, salt]);
            let start: Vec3 = std::array::from_fn(|axis| -range + edge * (cell[axis] as f64 + chance(axis as i64)));
            let points = stream(start, |at| {
                if at.iter().any(|v| v.abs() > range) {
                    return None;
                }
                (self.env[X], self.env[Y], self.env[Z]) = (at[0], at[1], at[2]);
                let value = [eval(p, self.env, self.functions), eval(q, self.env, self.functions), eval(r, self.env, self.functions)];
                let magnitude = dot(value, value).sqrt();
                if !(magnitude.is_finite() && magnitude > 0.0) {
                    return None;
                }
                let relative = magnitude / reference;
                let pace = SPACE_SPEED * edge * relative.min(STREAM_CAP) / magnitude;
                Some((value.map(|v| v * pace), relative.min(1.0)))
            });
            if points.len() >= STREAM_LEAST {
                ways.push((chance(3), points));
            }
        }
        self.streams.insert(row, Streams { range, ways });
    }

    /// The solid of a double or triple integral: the first coordinate over `u`, the second between `v` at that value, the
    /// third between `w` at those two; `system` converts the sheet's coordinates to (x, y, z).
    fn solid(&mut self, row: f64, u: (f64, f64), v: (&Expr, &Expr), w: (&Expr, &Expr), slots: [usize; 3], system: Option<System>) {
        let range = self.camera.range;
        let n = SOLID_CELLS;
        let stride = n + 1;
        let place = |c: Vec3| system.map_or(c, |system| system.cartesian(c));
        // The innermost variable runs along a straight line in x, y, z and r, φ, z; the polar angle runs along an arc.
        let steps = if system == Some(System::Spherical) { n } else { 1 };
        let (mut bottom, mut top) = (Vec::with_capacity(stride * stride), Vec::with_capacity(stride * stride));
        let mut columns = Vec::with_capacity(stride * stride);
        for i in 0..=n {
            let first = u.0 + (u.1 - u.0) * i as f64 / n as f64;
            self.env[slots[0]] = first;
            let (from, to) = (eval(v.0, self.env, self.functions), eval(v.1, self.env, self.functions));
            for j in 0..=n {
                let second = from + (to - from) * j as f64 / n as f64;
                self.env[slots[0]] = first;
                self.env[slots[1]] = second;
                let low = eval(w.0, self.env, self.functions);
                self.env[slots[0]] = first;
                self.env[slots[1]] = second;
                let high = eval(w.1, self.env, self.functions);
                // Where one bound has no value there is no solid: neither face is drawn.
                let both = if low.is_finite() && high.is_finite() { 0.0 } else { f64::NAN };
                bottom.push(place([first, second, low + both]));
                top.push(place([first, second, high + both]));
                columns.push([first, second, low + both, high + both]);
            }
        }
        let at = |i: usize, j: usize| i * stride + j;
        let between = |column: usize, step: usize| {
            let [first, second, low, high]: [f64; 4] = columns[column];
            place([first, second, if step == steps { high } else { low + (high - low) * step as f64 / steps as f64 }])
        };
        let face = |scene: &mut Self, quad: [Vec3; 4]| {
            if quad.iter().any(|p| p.iter().any(|value| !value.is_finite())) {
                return;
            }
            // A face without area (a side at r = 0, a cell at the pole of a ball) is left out.
            let area = cross(sub(quad[2], quad[0]), sub(quad[3], quad[1]));
            if dot(area, area) <= (range * 1e-7).powi(4) {
                return;
            }
            let Some(normal) = normalize(area).filter(|normal| normal.iter().all(|value| value.is_finite())) else { return };
            let clipped = clip_cube(&quad, &[0, 1, 2], range);
            if clipped.len() >= 3 {
                let shade = scene.shade(Some(normal));
                scene.push(POLYGON, row, shade, &clipped);
            }
        };
        for i in 0..n {
            for j in 0..n {
                for grid in [&bottom, &top] {
                    face(self, [grid[at(i, j)], grid[at(i + 1, j)], grid[at(i + 1, j + 1)], grid[at(i, j + 1)]]);
                }
            }
        }
        // The four sides, and the edges of the solid: around the top, around the bottom and up the corners.
        let rim: Vec<(usize, usize)> = (0..n).map(|k| (k, 0)).chain((0..n).map(|k| (n, k))).chain((0..n).map(|k| (n - k, n))).chain((0..n).map(|k| (0, n - k))).collect();
        let edge = |scene: &mut Self, a: Vec3, b: Vec3| {
            if a.iter().chain(&b).all(|value| value.is_finite())
                && dot(sub(a, b), sub(a, b)) > (range * 1e-9).powi(2)
                && let Some((a, b)) = clip_segment(a, b, range)
            {
                scene.push(SEGMENT, row, 1.0, &[a, b]);
            }
        };
        for (k, first) in rim.iter().enumerate() {
            let second = rim[(k + 1) % rim.len()];
            let (a, b) = (at(first.0, first.1), at(second.0, second.1));
            for step in 0..steps {
                face(self, [between(a, step), between(b, step), between(b, step + 1), between(a, step + 1)]);
            }
            edge(self, top[a], top[b]);
            edge(self, bottom[a], bottom[b]);
            if k % n == 0 {
                (0..steps).for_each(|step| edge(self, between(a, step), between(a, step + 1)));
            }
        }
    }

    /// The patch of a tangent plane around `point`, the point itself and, when `normal`, the normal vector there.
    fn tangent_plane(&mut self, row: f64, point: Vec3, gradient: [f64; 2], normal: bool) {
        let range = self.camera.range;
        let up = [-gradient[0], -gradient[1], 1.0];
        let (Some(along), Some(unit)) = (normalize([1.0, 0.0, gradient[0]]), normalize(up)) else { return };
        let across = cross(unit, along);
        let half = PATCH * range;
        let step = 2.0 * half / PATCH_CELLS as f64;
        let at = |s: f64, t: f64| -> Vec3 { std::array::from_fn(|k| point[k] + s * along[k] + t * across[k]) };
        let shade = self.shade(Some(unit));
        for j in 0..PATCH_CELLS {
            for i in 0..PATCH_CELLS {
                let (s, t) = (-half + step * i as f64, -half + step * j as f64);
                let quad = [at(s, t), at(s + step, t), at(s + step, t + step), at(s, t + step)];
                let clipped = clip_cube(&quad, &[0, 1, 2], range);
                if clipped.len() >= 3 {
                    self.push(POLYGON, row, shade, &clipped);
                }
            }
        }
        if point.iter().any(|value| value.abs() > range) {
            return;
        }
        // The point and the normal sit on the patch: lifted by one cell in depth so the cells around them do not cover them.
        let lift = step;
        if normal {
            let tip = std::array::from_fn(|k| point[k] + NORMAL_LENGTH * range * unit[k]);
            if let Some((a, b)) = clip_segment(point, tip, range) {
                self.push(VECTOR, row, 1.0, &[a, b]);
                if let Some(item) = self.items.last_mut() {
                    item.depth += lift;
                }
            }
        }
        self.push(POINT, row, 1.0, &[point]);
        if let Some(item) = self.items.last_mut() {
            item.depth += lift;
        }
    }

    fn point(&mut self, row: f64, p: Vec3) {
        if p.iter().all(|v| v.is_finite() && v.abs() <= self.camera.range) {
            self.push(POINT, row, 1.0, &[p]);
        }
    }

    fn push(&mut self, kind: f64, row: f64, shade: f64, points: &[Vec3]) {
        let projected: Vec<(f64, f64, f64)> = points.iter().map(|p| self.projector.screen(*p)).collect();
        let depth = projected.iter().map(|p| p.2).sum::<f64>() / projected.len() as f64;
        self.items.push(Item { kind, row, shade, depth, points: projected });
    }
}

/// The cube, the floor grid at z = 0, the axes, tick labels every five grid steps and the axis names.
fn frame(out: &mut Records, camera: &Camera, projector: &Projector) {
    let r = camera.range;
    let line = |out: &mut Records, kind: f64, axis: f64, a: Vec3, b: Vec3| {
        let (ax, ay, _) = projector.screen(a);
        let (bx, by, _) = projector.screen(b);
        out.push(kind, axis, 0.0, &[(ax, ay), (bx, by)]);
    };
    for corner in 0..8_u32 {
        let p = |bits: u32| [if bits & 1 == 0 { -r } else { r }, if bits & 2 == 0 { -r } else { r }, if bits & 4 == 0 { -r } else { r }];
        for bit in [1, 2, 4] {
            if corner & bit == 0 {
                line(out, BOX, 0.0, p(corner), p(corner | bit));
            }
        }
    }
    let step = nice(r / 10.0);
    let count = (r / step).floor() as i64;
    if count <= 200 {
        for k in -count..=count {
            if k == 0 {
                continue;
            }
            let value = k as f64 * step;
            let kind = if k % 5 == 0 { GRID_MAJOR } else { GRID };
            line(out, kind, 0.0, [value, -r, 0.0], [value, r, 0.0]);
            line(out, kind, 0.0, [-r, value, 0.0], [r, value, 0.0]);
        }
    }
    let unit = |axis: usize, value: f64| {
        let mut p = [0.0; 3];
        p[axis] = value;
        p
    };
    for axis in 0..3 {
        line(out, AXIS, axis as f64, unit(axis, -r), unit(axis, r));
        let label = step * 5.0;
        let ticks = (r / label).floor() as i64;
        for k in -ticks..=ticks {
            if k != 0 {
                let (x, y, _) = projector.screen(unit(axis, k as f64 * label));
                out.push(TICK, axis as f64, k as f64 * label, &[(x, y)]);
            }
        }
        let (x, y, _) = projector.screen(unit(axis, r * 1.12));
        out.push(AXIS_NAME, axis as f64, 0.0, &[(x, y)]);
    }
}

/// The nearest face in each cell of the frame.
struct DepthBuffer {
    columns: usize,
    rows: usize,
    depth: Vec<f64>,
    /// How much nearer a face has to be to cover a point: a particle on a surface stays in sight.
    slack: f64,
}

impl DepthBuffer {
    fn new(camera: &Camera, items: &[Item]) -> Self {
        let (columns, rows) = ((camera.width / DEPTH_CELL).ceil() as usize + 1, (camera.height / DEPTH_CELL).ceil() as usize + 1);
        let mut buffer = Self { columns, rows, depth: vec![f64::NEG_INFINITY; columns * rows], slack: camera.range * 0.02 };
        for item in items.iter().filter(|item| item.kind == POLYGON || item.kind == HUE_POLYGON) {
            for k in 1..item.points.len().saturating_sub(1) {
                buffer.triangle(item.points[0], item.points[k], item.points[k + 1]);
            }
            // A face smaller than a cell may miss every cell's centre.
            for point in &item.points {
                if let Some(index) = buffer.index(point.0, point.1) {
                    buffer.depth[index] = buffer.depth[index].max(point.2);
                }
            }
        }
        buffer
    }

    fn index(&self, x: f64, y: f64) -> Option<usize> {
        let (i, j) = (x / DEPTH_CELL, y / DEPTH_CELL);
        (i >= 0.0 && j >= 0.0 && (i as usize) < self.columns && (j as usize) < self.rows).then(|| j as usize * self.columns + i as usize)
    }

    fn triangle(&mut self, a: (f64, f64, f64), b: (f64, f64, f64), c: (f64, f64, f64)) {
        let area = (b.0 - a.0) * (c.1 - a.1) - (c.0 - a.0) * (b.1 - a.1);
        if area == 0.0 || !area.is_finite() {
            return;
        }
        let cells = |lo: f64, hi: f64, count: usize| ((lo / DEPTH_CELL - 0.5).ceil().max(0.0) as usize, ((hi / DEPTH_CELL - 0.5).floor() + 1.0).clamp(0.0, count as f64) as usize);
        let (i0, i1) = cells(a.0.min(b.0).min(c.0), a.0.max(b.0).max(c.0), self.columns);
        let (j0, j1) = cells(a.1.min(b.1).min(c.1), a.1.max(b.1).max(c.1), self.rows);
        for j in j0..j1 {
            for i in i0..i1 {
                let (x, y) = ((i as f64 + 0.5) * DEPTH_CELL, (j as f64 + 0.5) * DEPTH_CELL);
                let u = ((x - a.0) * (c.1 - a.1) - (c.0 - a.0) * (y - a.1)) / area;
                let v = ((b.0 - a.0) * (y - a.1) - (x - a.0) * (b.1 - a.1)) / area;
                if u >= 0.0 && v >= 0.0 && u + v <= 1.0 {
                    let depth = a.2 + u * (b.2 - a.2) + v * (c.2 - a.2);
                    let index = j * self.columns + i;
                    self.depth[index] = self.depth[index].max(depth);
                }
            }
        }
    }

    fn covers(&self, x: f64, y: f64, depth: f64) -> bool {
        self.index(x, y).is_some_and(|index| self.depth[index] > depth + self.slack)
    }
}

pub fn render(sheet: &mut Sheet, camera: Camera) -> Vec<f64> {
    let mut out = Records::default();
    if !camera.valid() {
        return out.0;
    }
    let projector = Projector::new(&camera);
    frame(&mut out, &camera, &projector);
    let Sheet { env, functions, cenv, cfunctions, rows, meshes, streams } = sheet;
    let mut scene = Scene {
        camera,
        projector,
        env: env.as_mut_slice(),
        functions: functions.as_slice(),
        cenv: cenv.as_mut_slice(),
        cfunctions: cfunctions.as_slice(),
        meshes,
        streams,
        items: Vec::new(),
    };
    for (index, row) in rows.iter().enumerate() {
        let Some(plot) = row.plot().filter(|_| !row.hidden) else { continue };
        if let Plot::Implicit3(field) = plot {
            scene.implicit(index, field);
            continue;
        }
        if let Plot::Field3 { x, y, z } = plot {
            scene.field(index, (x, y, z), row.flow);
            continue;
        }
        let index = index as f64;
        match plot {
            Plot::Surface { expr, axis, floor } => scene.surface(index, expr, *axis, *floor),
            Plot::Curve3 { x, y, z, from, to, system } => scene.curve(index, (x, y, z), *from, *to, *system),
            Plot::Point3 { x, y, z } => scene.point(index, [*x, *y, *z]),
            Plot::ComplexSurface { expr, hue, height } => scene.complex_surface(index, expr, hue, *height),
            Plot::ComplexPoint { re, im, .. } => scene.point(index, [*re, *im, 0.0]),
            Plot::CoordSurface { expr, system, given, u, v } => scene.coord_surface(index, expr, *system, *given, *u, *v),
            Plot::ParamSurface { x, y, z, u, v, slots, system } => scene.param_surface(index, (x, y, z), *u, *v, *slots, *system),
            Plot::Volume { u, v, w, slots, system, .. } => scene.solid(index, *u, (&v.0, &v.1), (&w.0, &w.1), *slots, *system),
            Plot::TangentPlane { point, gradient, normal } => scene.tangent_plane(index, *point, *gradient, *normal),
            _ => {}
        }
    }
    // Far items first; points and curves win ties so they stay visible on a surface.
    scene.items.sort_by(|a, b| a.depth.total_cmp(&b.depth).then(a.kind.total_cmp(&b.kind)));
    for item in &scene.items {
        let points: Vec<(f64, f64)> = item.points.iter().map(|p| (p.0, p.1)).collect();
        out.push(item.kind, item.row, item.shade, &points);
    }
    let flowing: Vec<usize> = rows.iter().enumerate().filter(|(_, row)| row.flow && !row.hidden && matches!(row.plot(), Some(Plot::Field3 { .. }))).map(|(index, _)| index).collect();
    if flowing.is_empty() {
        return out.0;
    }
    let faces = DepthBuffer::new(&scene.camera, &scene.items);
    for row in flowing {
        let Some(streams) = scene.streams.get(&row) else { continue };
        for (phase, points) in &streams.ways {
            let way: Vec<(f64, f64)> = points
                .iter()
                .flat_map(|(point, relative)| {
                    let (sx, sy, depth) = scene.projector.screen(*point);
                    let near = 0.5 + 0.5 * (depth / (scene.camera.range * 3_f64.sqrt())).clamp(-0.96, 1.0);
                    [(sx, sy), (*relative, if faces.covers(sx, sy, depth) { -near } else { near })]
                })
                .collect();
            out.push(STREAM, row as f64, *phase, &way);
        }
    }
    out.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet::{Mode, RowInput, analyze, analyze_in};

    const CAMERA: Camera = Camera { width: 600.0, height: 400.0, yaw: -0.6, pitch: 0.45, range: 10.0 };

    struct Record {
        kind: f64,
        row: f64,
        value: f64,
        points: Vec<(f64, f64)>,
    }

    fn records(texts: &[&str], camera: Camera) -> Vec<Record> {
        records_in(Mode::Space, texts, camera)
    }

    fn plain_rows(texts: &[&str]) -> Vec<RowInput> {
        texts.iter().map(|text| RowInput { text: text.to_string(), ..RowInput::default() }).collect()
    }

    fn records_in(mode: Mode, texts: &[&str], camera: Camera) -> Vec<Record> {
        drawn(analyze(mode, &plain_rows(texts)), camera)
    }

    fn records_in_system(system: System, texts: &[&str], camera: Camera) -> Vec<Record> {
        drawn(analyze_in(system, &plain_rows(texts)), camera)
    }

    fn drawn(mut sheet: Sheet, camera: Camera) -> Vec<Record> {
        let data = render(&mut sheet, camera);
        let mut out = Vec::new();
        let mut at = 0;
        while at < data.len() {
            let count = data[at + 3] as usize;
            let points = (0..count).map(|i| (data[at + 4 + 2 * i], data[at + 5 + 2 * i])).collect();
            out.push(Record { kind: data[at], row: data[at + 1], value: data[at + 2], points });
            at += 4 + 2 * count;
        }
        out
    }

    #[test]
    fn the_frame_comes_first_with_box_grid_axes_and_labels() {
        let found = records(&[], CAMERA);
        assert_eq!(found.iter().filter(|r| r.kind == BOX).count(), 12);
        assert_eq!(found.iter().filter(|r| r.kind == AXIS).count(), 3);
        assert_eq!(found.iter().filter(|r| r.kind == AXIS_NAME).count(), 3);
        // Grid step 1 at range 10: 20 lines per direction besides the axis, ticks at ±5 and ±10.
        assert_eq!(found.iter().filter(|r| r.kind == GRID || r.kind == GRID_MAJOR).count(), 40);
        let ticks: Vec<f64> = found.iter().filter(|r| r.kind == TICK && r.row == 0.0).map(|r| r.value).collect();
        assert_eq!(ticks, [-10.0, -5.0, 5.0, 10.0]);
        for record in &found {
            for (x, y) in &record.points {
                assert!((0.0..=CAMERA.width).contains(x) && (0.0..=CAMERA.height).contains(y), "{x}, {y}");
            }
        }
    }

    #[test]
    fn a_paraboloid_is_clipped_to_the_cube_and_sorted_back_to_front() {
        let found = records(&["x^2 + y^2"], CAMERA);
        let polygons: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON).collect();
        assert!(polygons.len() > 200, "{} polygons", polygons.len());
        assert!(polygons.iter().all(|p| p.row == 0.0 && (0.3..=1.0).contains(&p.value) && p.points.len() >= 3));
        // Everything kept lies inside the projected cube.
        for polygon in &polygons {
            for (x, y) in &polygon.points {
                assert!((0.0..=CAMERA.width).contains(x) && (0.0..=CAMERA.height).contains(y));
            }
        }
        let first_item = found.iter().position(|r| r.kind < BOX).unwrap();
        assert!(found[first_item..].iter().all(|r| r.kind < BOX));
    }

    #[test]
    fn surfaces_along_each_axis_curves_and_points() {
        let found = records(&["z = 2", "x = y z / 10", "y = sin(x) + z / 5", "(5cos t, 5sin t, t / 2)", "(1, 2, 3)", "(1, 2, 30)"], CAMERA);
        for row in 0..3 {
            assert!(found.iter().filter(|r| r.kind == POLYGON && r.row == row as f64).count() > 1000, "row {row}");
        }
        let segments = found.iter().filter(|r| r.kind == SEGMENT && r.row == 3.0).count();
        assert!(segments > 300, "{segments} segments");
        assert_eq!(found.iter().filter(|r| r.kind == POINT).map(|r| r.row).collect::<Vec<_>>(), [4.0]);
    }

    #[test]
    fn complex_surfaces_are_domain_coloured_over_the_plane() {
        let found = records_in(Mode::ComplexSpace, &["w = z^2 - 4", "f(z) = 1 / z", "Re(z^2)", "2 + 3i", "a = 1"], CAMERA);
        let cells = |row: f64| found.iter().filter(move |r| r.kind == HUE_POLYGON && r.row == row);
        // |z² − 4| stays inside the cube only near the origin; 1/z almost everywhere.
        for (row, least) in [(0.0, 200), (1.0, 3000), (2.0, 500)] {
            assert!(cells(row).count() > least, "row {row}: {}", cells(row).count());
        }
        for cell in cells(0.0) {
            let (shade, hue) = (cell.value.floor() / 32.0, cell.value.fract());
            assert!((0.25..=1.0).contains(&shade) && (0.0..1.0).contains(&hue), "{}", cell.value);
        }
        // z² − 4 takes every argument, so its cells span the whole colour wheel.
        let hues: Vec<f64> = cells(0.0).map(|cell| cell.value.fract()).collect();
        assert!(hues.iter().any(|hue| *hue < 0.1) && hues.iter().any(|hue| (0.45..0.55).contains(hue)) && hues.iter().any(|hue| *hue > 0.9));
        assert_eq!(found.iter().filter(|r| r.kind == POINT).map(|r| r.row).collect::<Vec<_>>(), [3.0]);
        assert!(found.iter().all(|r| r.kind != POLYGON));
    }

    #[test]
    fn a_tangent_plane_is_a_patch_with_its_point_and_normal() {
        let found = records(&["f(x, y) = (x^2 + y^2) / 5 - 6", "tangent(f, 3, 2)"], CAMERA);
        let patch: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON && r.row == 1.0).collect();
        assert_eq!(patch.len(), PATCH_CELLS * PATCH_CELLS);
        // One flat plane: every cell has the same shade.
        assert!(patch.iter().all(|cell| cell.value == patch[0].value));
        let points: Vec<&Record> = found.iter().filter(|r| r.kind == POINT && r.row == 1.0).collect();
        let vectors: Vec<&Record> = found.iter().filter(|r| r.kind == VECTOR && r.row == 1.0).collect();
        assert_eq!((points.len(), vectors.len()), (1, 1));
        // The normal starts at the point of contact and has a fixed share of the cube's size on screen.
        let projector = Projector::new(&CAMERA);
        let (px, py, _) = projector.screen([3.0, 2.0, 13.0 / 5.0 - 6.0]);
        assert!((vectors[0].points[0].0 - px).abs() < 1e-9 && (vectors[0].points[0].1 - py).abs() < 1e-9);
        assert!((points[0].points[0].0 - px).abs() < 1e-9);
        let length = |camera: Camera| {
            let found = records(&["f(x, y) = x y / 10", "tangent(f, 1, 0.5)"], camera);
            let vector = found.iter().find(|r| r.kind == VECTOR).unwrap();
            let patch: Vec<f64> = found.iter().filter(|r| r.kind == POLYGON && r.row == 1.0).flat_map(|r| r.points.iter().map(|p| p.0)).collect();
            let width = patch.iter().copied().fold(f64::NEG_INFINITY, f64::max) - patch.iter().copied().fold(f64::INFINITY, f64::min);
            ((vector.points[1].0 - vector.points[0].0).hypot(vector.points[1].1 - vector.points[0].1), width)
        };
        let (wide, near) = (length(CAMERA), length(Camera { range: 7.0, ..CAMERA }));
        assert!((wide.0 - near.0).abs() < 1e-6 && (wide.1 - near.1).abs() < 1e-6, "{wide:?} {near:?}");
        // Without its normal the row draws no vector; a point outside the cube draws only the part of its patch inside.
        let inputs = [RowInput { text: "tangent(x y / 4, 2, 1)".into(), hide_normal: true, ..RowInput::default() }];
        let mut sheet = analyze(Mode::Space, &inputs);
        let data = render(&mut sheet, CAMERA);
        let (mut at, mut kinds) = (0, Vec::new());
        while at < data.len() {
            kinds.push(data[at]);
            at += 4 + 2 * data[at + 3] as usize;
        }
        assert!(kinds.contains(&POINT) && kinds.contains(&POLYGON) && !kinds.contains(&VECTOR));
        let outside = records(&["tangent(x / 4, 11, 0)"], CAMERA);
        assert!(outside.iter().all(|r| r.kind != POINT && r.kind != VECTOR));
        assert!(outside.iter().any(|r| r.kind == POLYGON));
        for record in outside.iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                assert!((0.0..=CAMERA.width).contains(x) && (0.0..=CAMERA.height).contains(y));
            }
        }
    }

    #[test]
    fn a_polygon_is_clipped_to_the_cube_on_every_axis() {
        let square = [[-15.0, -15.0, 12.0], [15.0, -15.0, 0.0], [15.0, 15.0, -12.0], [-15.0, 15.0, 0.0]];
        let clipped = clip_cube(&square, &[0, 1, 2], 10.0);
        assert!(clipped.len() >= 3);
        assert!(clipped.iter().all(|p| p.iter().all(|value| value.abs() <= 10.0 + 1e-9)), "{clipped:?}");
        assert!(clip_cube(&[[20.0, 0.0, 0.0], [21.0, 0.0, 0.0], [20.0, 1.0, 0.0]], &[0, 1, 2], 10.0).is_empty());
    }

    #[test]
    fn curves_and_surfaces_in_coordinates_are_the_ones_in_space() {
        let same = |system: System, written: &str, plain: &str| {
            let (a, b) = (records_in_system(system, &[written], CAMERA), records(&[plain], CAMERA));
            assert_eq!(a.len(), b.len(), "{written}");
            for (a, b) in a.iter().zip(&b) {
                assert_eq!(a.kind, b.kind);
                for (p, q) in a.points.iter().zip(&b.points) {
                    assert!((p.0 - q.0).abs() < 1e-6 && (p.1 - q.1).abs() < 1e-6, "{written}");
                }
            }
        };
        same(System::Cylindrical, "(2, t, t / 4)", "(2cos t, 2sin t, t / 4)");
        same(System::Spherical, "(3, t, π/4)", "(3 sin(π/4) cos t, 3 sin(π/4) sin t, 3 cos(π/4) + 0t)");
        same(System::Cylindrical, "(4 + cos v, u, sin v)", "((4 + cos v) cos u, (4 + cos v) sin u, sin v)");
        same(System::Cylindrical, "x^2 + z^2 = 9 - y^2", "x^2 + z^2 = 9 - y^2");
    }

    #[test]
    fn cylindrical_surfaces_are_shaded_and_stay_inside_the_cube() {
        let found = records_in_system(System::Cylindrical, &["r = 2", "z = r^2 / 4", "r = 1 + cos(φ)", "z = φ / 2", "φ = π/4", "r = 30"], CAMERA);
        for row in 0..5 {
            let polygons: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON && r.row == row as f64).collect();
            assert!(polygons.len() > 1000, "row {row}: {}", polygons.len());
            assert!(polygons.iter().all(|p| (0.3..=1.0).contains(&p.value) && p.points.len() >= 3));
        }
        // A cylinder wider than the cube's diagonal never reaches into it.
        assert!(found.iter().all(|r| r.row != 5.0 || r.kind >= BOX));
        // Seen from above, the cylinder r = 2 projects onto the circle of radius 2 about the axis.
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, ..CAMERA };
        let projector = Projector::new(&top);
        let (cx, cy, _) = projector.screen([0.0, 0.0, 0.0]);
        let radius = 2.0 * projector.scale;
        for record in records_in_system(System::Cylindrical, &["r = 2"], top).iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                assert!((((x - cx).powi(2) + (y - cy).powi(2)).sqrt() - radius).abs() < 0.5, "{x}, {y}");
            }
        }
    }

    #[test]
    fn spherical_surfaces_are_shaded_and_stay_inside_the_cube() {
        let found = records_in_system(System::Spherical, &["ρ = 2", "φ = π/4", "ρ = 1 + cos(θ)", "θ = π/3", "ρ = 30"], CAMERA);
        for row in 0..4 {
            let polygons: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON && r.row == row as f64).collect();
            assert!(polygons.len() > 1000, "row {row}: {}", polygons.len());
            assert!(polygons.iter().all(|p| (0.3..=1.0).contains(&p.value) && p.points.len() >= 3));
        }
        // A sphere beyond the cube's corners draws nothing.
        assert!(found.iter().all(|r| r.row != 4.0 || r.kind >= BOX));
        // An orthographic sphere of radius 2 fills the disc of radius 2 about the projected centre.
        let projector = Projector::new(&CAMERA);
        let (cx, cy, _) = projector.screen([0.0, 0.0, 0.0]);
        let radius = 2.0 * projector.scale;
        let mut farthest: f64 = 0.0;
        for record in records_in_system(System::Spherical, &["ρ = 2"], CAMERA).iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                farthest = farthest.max(((x - cx).powi(2) + (y - cy).powi(2)).sqrt());
            }
        }
        assert!((farthest - radius).abs() < 0.5, "{farthest} vs {radius}");
        // A sphere larger than the cube is cut to it: from above, nothing lies outside the projected cube's square.
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, yaw: 0.0, ..CAMERA };
        let projector = Projector::new(&top);
        let (cx, cy, _) = projector.screen([0.0, 0.0, 0.0]);
        let half = 10.0 * projector.scale;
        let cut = records_in_system(System::Spherical, &["ρ = 12"], top);
        assert!(cut.iter().filter(|r| r.kind == POLYGON).count() > 200);
        for record in cut.iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                assert!((x - cx).abs() <= half + 1e-6 && (y - cy).abs() <= half + 1e-6, "{x}, {y}");
            }
        }
    }

    #[test]
    fn parametric_surfaces_are_shaded_and_clipped_to_the_cube() {
        let small = Camera { range: 4.0, ..CAMERA };
        let found = records(&[
            "((2 + cos v) cos u, (2 + cos v) sin u, sin v)",
            "((1 + v / 2 cos(u / 2)) cos u, (1 + v / 2 cos(u / 2)) sin u, v / 2 sin(u / 2))",
            "(u cos v, u sin v, v)",
            "(u cos v, u sin v, u)",
        ], small);
        for row in 0..4 {
            let polygons: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON && r.row == row as f64).collect();
            assert!(polygons.len() > 1000, "row {row}: {}", polygons.len());
            assert!(polygons.iter().all(|p| (0.3..=1.0).contains(&p.value) && p.points.len() >= 3));
        }
        // Seen from above, the torus fills the ring between radius 1 and 3; the cone, which leaves the cube, stays inside its square.
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, yaw: 0.0, ..small };
        let projector = Projector::new(&top);
        let (cx, cy, _) = projector.screen([0.0, 0.0, 0.0]);
        let torus = records(&["((2 + cos v) cos u, (2 + cos v) sin u, sin v)"], top);
        for record in torus.iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                let radius = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt() / projector.scale;
                assert!((0.99..=3.01).contains(&radius), "{radius}");
            }
        }
        let half = 4.0 * projector.scale;
        for record in records(&["(u cos v, u sin v, u)"], top).iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                assert!((x - cx).abs() <= half + 1e-6 && (y - cy).abs() <= half + 1e-6, "{x}, {y}");
            }
        }
    }

    #[test]
    fn implicit_surfaces_are_extracted_shaded_and_kept_for_orbiting() {
        let small = Camera { range: 4.0, ..CAMERA };
        let texts = ["x^2 + y^2 + z^2 = 4", "x^2 + y^2 = z^2", "x^2/4 + y^2 + z^2/9 = 1", "x^2 + y^2 - z^2 = 1", "z^2 - x^2 - y^2 = 1", "z = x y / 4"];
        let found = records(&texts, small);
        for row in 0..5 {
            let polygons: Vec<&Record> = found.iter().filter(|r| r.kind == POLYGON && r.row == row as f64).collect();
            assert!(polygons.len() > 300, "row {row}: {}", polygons.len());
            assert!(polygons.iter().all(|p| (0.3..=1.0).contains(&p.value) && p.points.len() >= 3));
        }
        // The explicit row keeps the grid path: one cell per grid square.
        assert_eq!(found.iter().filter(|r| r.kind == POLYGON && r.row == 5.0).count(), CELLS * CELLS);
        // Seen from above, the sphere of radius 2 fills the disc of radius 2, and the cone, cut by the cube, its square.
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, yaw: 0.0, ..small };
        let projector = Projector::new(&top);
        let (cx, cy, _) = projector.screen([0.0, 0.0, 0.0]);
        let mut farthest: f64 = 0.0;
        for record in records(&["x^2 + y^2 + z^2 = 4"], top).iter().filter(|r| r.kind == POLYGON) {
            for (x, y) in &record.points {
                farthest = farthest.max(((x - cx).powi(2) + (y - cy).powi(2)).sqrt() / projector.scale);
            }
        }
        assert!((farthest - 2.0).abs() < 0.05, "{farthest}");
        let cone = records(&["x^2 + y^2 = z^2"], top);
        let half = 4.0 * projector.scale;
        assert!(cone.iter().filter(|r| r.kind == POLYGON).all(|r| r.points.iter().all(|(x, y)| (x - cx).abs() <= half + 1e-6 && (y - cy).abs() <= half + 1e-6)));
        // The mesh is extracted once per cube: orbiting reuses it, zooming replaces it.
        let inputs = [RowInput { text: "x^2 + y^2 + z^2 = 4".into(), ..RowInput::default() }];
        let mut sheet = analyze(Mode::Space, &inputs);
        let first = render(&mut sheet, small).len();
        let quads = sheet.meshes[&0].polygons.len();
        assert!(render(&mut sheet, Camera { yaw: 1.0, ..small }).len() == first && sheet.meshes[&0].polygons.len() == quads);
        render(&mut sheet, Camera { range: 8.0, ..small });
        assert_eq!(sheet.meshes[&0].range, 8.0);
        assert!(sheet.meshes[&0].polygons.len() < quads);
        // A pole is no surface: 1/x = 0 has no zero, though 1/x changes sign across x = 0.
        assert!(records(&["1/x = 0"], small).iter().all(|r| r.kind != POLYGON));
        // Neither does the jump of a step, or of an angle at the end of its turn.
        assert!(records(&["floor(x) = 0.5 + 0y + 0z"], small).iter().all(|r| r.kind != POLYGON));
        assert!(records(&["tanh(200 x) = 0y + 0z"], small).iter().any(|r| r.kind == POLYGON));
        assert!(records_in_system(System::Cylindrical, &["φ + r + 0z = 2 + 4π"], small).iter().all(|r| r.kind != POLYGON));
        let mut jump = analyze_in(System::Cylindrical, &plain_rows(&["φ + r = 2"]));
        render(&mut jump, small);
        for (polygon, _) in &jump.meshes[&0].polygons {
            for [x, y, _] in polygon {
                let (r, phi) = ((x * x + y * y).sqrt(), y.atan2(*x).rem_euclid(TAU));
                assert!((phi + r - 2.0).abs() < 0.3 || r < 0.2, "({x}, {y}) is off the surface");
            }
        }
    }

    #[test]
    fn vector_fields_draw_one_arrow_per_lattice_cell() {
        let found = records(&["F(x, y, z) = (-y, x, z / 4)", "(0, 0, 1 + 0z)"], CAMERA);
        let arrows = |row: f64| found.iter().filter(move |r| r.kind == ARROW && r.row == row);
        // The rotating field vanishes only at the centre cell (the origin); the uniform one fills every cell.
        assert_eq!(arrows(0.0).count(), FIELD_CELLS.pow(3) - 1);
        assert_eq!(arrows(1.0).count(), FIELD_CELLS.pow(3));
        assert!(arrows(0.0).all(|r| r.points.len() == 2 && (0.0..=1.0).contains(&r.value)));
        assert!(arrows(1.0).all(|r| r.value == 1.0));
        // Seen from above, a uniform field along z projects to nothing longer than a pixel; one along x spans 0.8 of a cell.
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, yaw: 0.0, ..CAMERA };
        let projector = Projector::new(&top);
        let edge = 2.0 * top.range / FIELD_CELLS as f64 * projector.scale;
        for record in records(&["(1 + 0x, 0, 0)"], top).iter().filter(|r| r.kind == ARROW) {
            let length = (record.points[1].0 - record.points[0].0).hypot(record.points[1].1 - record.points[0].1);
            assert!((length - FIELD_REACH * edge).abs() < 1e-6, "{length} vs {edge}");
        }
    }

    #[test]
    fn level_curves_of_a_surface_lie_on_the_floor_of_the_cube() {
        let inputs = [RowInput { text: "z = (x^2 + y^2) / 5 - 6".into(), floor: true, ..RowInput::default() }, RowInput { text: "x = y z / 10".into(), floor: true, ..RowInput::default() }];
        let top = Camera { pitch: std::f64::consts::FRAC_PI_2, yaw: 0.0, ..CAMERA };
        let mut sheet = analyze(Mode::Space, &inputs);
        let data = render(&mut sheet, top);
        let projector = Projector::new(&top);
        let (cx, cy, _) = projector.screen([0.0, 0.0, -10.0]);
        let mut levels = Vec::new();
        let mut at = 0;
        while at < data.len() {
            let count = data[at + 3] as usize;
            if data[at] == CONTOUR {
                assert_eq!(data[at + 1], 0.0, "only the surface along z draws level curves");
                let level = data[at + 2];
                levels.push(level);
                // From above, the level c of (x² + y²)/5 − 6 is the circle of radius √(5(c + 6)).
                for k in 0..count {
                    let r = ((data[at + 4 + 2 * k] - cx).powi(2) + (data[at + 5 + 2 * k] - cy).powi(2)).sqrt() / projector.scale;
                    assert!((r - (5.0 * (level + 6.0)).sqrt()).abs() < 0.1, "level {level}: radius {r}");
                }
            }
            at += 4 + 2 * count;
        }
        levels.dedup();
        assert_eq!(levels, [-4.0, -2.0, 0.0, 2.0, 4.0, 6.0, 8.0], "levels the surface takes inside the cube (−6 to just under 10), on a step of 2");
        // Seen from the side the floor lines are farthest and come before the surface.
        let side = records(&["z = (x^2 + y^2) / 5 - 6"], CAMERA);
        assert!(side.iter().all(|r| r.kind != CONTOUR));
    }

    #[test]
    fn asymptotes_and_hidden_rows_draw_nothing_across_the_cube() {
        let found = records(&["1/x"], CAMERA);
        let projector = Projector::new(&CAMERA);
        let (_, top, _) = projector.screen([0.0, 0.0, 10.0]);
        let (_, bottom, _) = projector.screen([0.0, 0.0, -10.0]);
        let tall = (bottom - top).abs() * 0.9;
        for polygon in found.iter().filter(|r| r.kind == POLYGON) {
            let ys = polygon.points.iter().map(|p| p.1);
            let (low, high) = ys.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), y| (lo.min(y), hi.max(y)));
            assert!(high - low < tall, "a wall spans the cube");
        }
        let inputs = [RowInput { text: "x + y".into(), hidden: true, ..RowInput::default() }];
        let mut sheet = analyze(Mode::Space, &inputs);
        let data = render(&mut sheet, CAMERA);
        let mut at = 0;
        while at < data.len() {
            assert!(data[at] >= BOX, "a hidden row was drawn");
            at += 4 + 2 * data[at + 3] as usize;
        }
    }

    #[test]
    fn a_double_integral_is_the_solid_under_its_surface() {
        let solid = records(&["int(4 - x^2 - y^2, -1, 1, -1, 1)"], CAMERA);
        let faces: Vec<&Record> = solid.iter().filter(|record| record.kind == POLYGON).collect();
        // Top, bottom and four sides of the grid, all inside the cube.
        assert_eq!(faces.len(), 2 * SOLID_CELLS * SOLID_CELLS + 4 * SOLID_CELLS);
        assert_eq!(SOLID_CELLS, 32);
        assert!(faces.iter().all(|record| record.row == 0.0 && record.points.len() >= 3));
        assert_eq!(solid.iter().filter(|record| record.kind == SEGMENT).count(), 8 * SOLID_CELLS + 4);
        // A solid reaching out of the cube is cut at its faces: nothing is drawn beyond the cube's outline on screen.
        let frame: Vec<(f64, f64)> = solid.iter().filter(|record| record.kind == BOX).flat_map(|record| record.points.clone()).collect();
        let tall = records(&["int(30, -1, 1, -1, 1)"], CAMERA);
        let (low, high) = frame.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), p| (low.min(p.1), high.max(p.1)));
        assert!(tall.iter().filter(|record| record.kind == POLYGON).all(|record| record.points.iter().all(|p| p.1 >= low - 1e-9 && p.1 <= high + 1e-9)));
    }

    #[test]
    fn a_triple_integral_draws_the_region_between_its_bounds() {
        // The ball of radius 3: y between ±√(9 − x²), z between ±√(9 − x² − y²).
        let ball = records(&["int(1, -3, 3, -sqrt(9 - x^2), sqrt(9 - x^2), -sqrt(9 - x^2 - y^2), sqrt(9 - x^2 - y^2))"], CAMERA);
        let faces = ball.iter().filter(|record| record.kind == POLYGON).count();
        assert!(faces >= 2 * SOLID_CELLS * (SOLID_CELLS - 2), "{faces}");
        // A hidden row and an undefined bound draw nothing.
        let inputs = [RowInput { text: "int(1, 0, 1, 0, 1, 0, 1)".into(), hidden: true, ..RowInput::default() }];
        let mut sheet = analyze(Mode::Space, &inputs);
        let hidden = render(&mut sheet, CAMERA);
        assert_eq!(hidden.len(), render(&mut analyze(Mode::Space, &[]), CAMERA).len());
        assert!(records(&["int(1, 0, 1, 0, 1, ln(-1), 1)"], CAMERA).iter().all(|record| record.kind != POLYGON));
    }

    /// The streams of a frame: their start in the cycle and their points as (x, y, relative, nearness).
    fn streams_of(sheet: &mut Sheet, camera: Camera) -> Vec<(f64, Vec<[f64; 4]>)> {
        let data = render(sheet, camera);
        let (mut out, mut at) = (Vec::new(), 0);
        while at < data.len() {
            let count = data[at + 3] as usize;
            if data[at] == STREAM {
                out.push((data[at + 2], data[at + 4..at + 4 + 2 * count].chunks(4).map(|p| [p[0], p[1], p[2], p[3]]).collect()));
            }
            at += 4 + 2 * count;
        }
        out
    }

    #[test]
    fn flowing_fields_carry_streams_that_orbiting_keeps_and_faces_cover() {
        let row = |text: &str, flow: bool| RowInput { text: text.into(), flow, ..RowInput::default() };
        assert!(streams_of(&mut analyze(Mode::Space, &[row("(-y, x, 0)", false)]), CAMERA).is_empty());
        let mut sheet = analyze(Mode::Space, &[row("(-y, x, 0)", true)]);
        let streams = streams_of(&mut sheet, CAMERA);
        assert!(streams.len() > 300, "{}", streams.len());
        assert!(streams.iter().all(|(phase, points)| (0.0..1.0).contains(phase) && points.iter().all(|p| p[3] > 0.0 && p[3] <= 1.0 && (0.0..=1.0).contains(&p[2]))));
        // The particles of a rotation stay on their circles.
        for (_, points) in &sheet.streams[&0].ways {
            let radius = |p: [f64; 3]| p[0].hypot(p[1]);
            let first = radius(points[0].0);
            assert!(points.iter().all(|(p, _)| (radius(*p) - first).abs() < 1e-3 * (1.0 + first) && p[2] == points[0].0[2]));
        }
        // Orbiting keeps the ways, zooming traces them again, and a hidden row has none.
        let ways = sheet.streams[&0].ways.clone();
        streams_of(&mut sheet, Camera { yaw: 1.0, ..CAMERA });
        assert_eq!(format!("{:?}", sheet.streams[&0].ways), format!("{ways:?}"));
        streams_of(&mut sheet, Camera { range: 4.0, ..CAMERA });
        assert_eq!(sheet.streams[&0].range, 4.0);
        assert!(streams_of(&mut analyze(Mode::Space, &[RowInput { hidden: true, ..row("(-y, x, 0)", true) }]), CAMERA).is_empty());
        // Seen from above, a plane at z = 0 covers the particles below it and none above it.
        let top = Camera { pitch: TAU / 4.0 - 1e-6, ..CAMERA };
        let mut covered = analyze(Mode::Space, &[row("F(x, y, z) = (1, 0, 0)", true), row("z = 0x", false)]);
        let found = streams_of(&mut covered, top);
        for ((_, way), (_, points)) in covered.streams[&0].ways.iter().zip(&found) {
            for ((world, _), shown) in way.iter().zip(points) {
                if world[2].abs() > 0.5 && world[0].abs() < 9.5 && world[1].abs() < 9.5 {
                    assert_eq!(shown[3] < 0.0, world[2] < 0.0, "{world:?}");
                }
            }
        }
    }

    #[test]
    fn solids_in_cylindrical_and_spherical_coordinates_are_round() {
        let camera = Camera { range: 4.0, ..CAMERA };
        let frame = records_in_system(System::Cylindrical, &[], camera).len();
        // A cylinder of radius 2 from z = 0 to 3: its side at r = 0 has no area and is left out.
        let cylinder = records_in_system(System::Cylindrical, &["int(1, 0, 2, 0, 2π, 0, 3)"], camera);
        let faces = cylinder.iter().filter(|record| record.kind == POLYGON).count();
        assert_eq!(faces, 2 * SOLID_CELLS * SOLID_CELLS + 3 * SOLID_CELLS);
        assert!(cylinder.len() > frame);
        // The ball of radius 2 fills a disc on screen: every face lies within 2 units of the centre.
        let ball = records_in_system(System::Spherical, &["int(1, 0, 2, 0, 2π, 0, π)"], camera);
        let scale = Projector::new(&camera).scale;
        let faces: Vec<&Record> = ball.iter().filter(|record| record.kind == POLYGON).collect();
        assert!(faces.len() > SOLID_CELLS * SOLID_CELLS);
        let reach = |faces: &[&Record], ways: [f64; 2]| faces.iter().flat_map(|record| &record.points).map(|p| (p.0 - 300.0) * ways[0] + (p.1 - 200.0) * ways[1]).fold(f64::MIN, f64::max) / scale;
        for turn in 0..8 {
            let (sin, cos) = (f64::from(turn) * TAU / 8.0).sin_cos();
            assert!((reach(&faces, [cos, sin]) - 2.0).abs() < 0.04, "turn {turn}: {}", reach(&faces, [cos, sin]));
        }
        // The cap of an ice-cream cone is round too: it reaches the full radius above the pole.
        let side = Camera { pitch: 0.0, ..camera };
        let cone = records_in_system(System::Spherical, &["int(1, 0, 2, 0, 2π, 0, π/4)"], side);
        let cone: Vec<&Record> = cone.iter().filter(|record| record.kind == POLYGON).collect();
        assert!((reach(&cone, [0.0, -1.0]) - 2.0).abs() < 0.04);
        assert!((reach(&cone, [1.0, 0.0]) - 2.0_f64.sqrt()).abs() < 0.04);
    }
}
