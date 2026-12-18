/**
 * Flat3D — minimal wireframe renderer that projects 3D points onto a 2D canvas.
 *
 * Pipeline (once per draw):
 *   world point -> rotate around the model center
 *               -> camera space (camera at +Z looking towards -Z)
 *               -> perspective divide -> screen pixels
 *
 * The caller's data is never mutated, so `rotate()` + `draw()` can be called
 * every frame. The model is automatically centered and scaled to fit the canvas.
 */

const DEFAULT_OPTIONS = {
  background: null, // CSS color painted on every clear(), null = transparent
  color: "#000", // stroke color
  lineWidth: 1, // stroke width in CSS pixels
  border: "3px white solid", // CSS border applied to the canvas, null = none
  dpr: null, // null = window.devicePixelRatio (clamped to 1..3)
  fill: 0.9, // fraction of the canvas the model is fitted into (0..1)
  cameraDistance: 2.5, // camera distance, in units of the model radius
  rotation: null, // initial model rotation in radians: { x, y, z }
  autoFit: true, // refit the camera while rotating (false = constant scale)
  scale: 1, // model size multiplier applied on top of the auto-fit
  mode: "auto", // "auto" | "all" | "edges" | "vertex" | "faces" (or an array)
  vertexSize: 3, // radius of the vertex dots in CSS pixels
  faceStyle: null, // CSS fill for faces; null = translucent version of `color`
  faceOpacity: 0.25, // alpha used when faceStyle is null
  faceStroke: true, // also outline the faces with `color` / `lineWidth`
  cull: true, // skip back-facing faces (needs consistent winding)
};


const MIN_DEPTH = 1e-3;
const EMPTY_SEGMENTS = [];
const EMPTY_FACES = [];
const TWO_PI = Math.PI * 2;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Normalize the display mode option into a `{ vertex, edges, faces }` flag set.
 *   "auto"  -> edges (+ faces when the model has face rings); "edges" for
 *              line models, "vertex" for point clouds
 *   "all"   -> everything
 *   "edges" -> lines only (the classic wireframe)
 *   "vertex"/"vertices"/"points" -> dots only
 *   "faces"/"surface" -> filled faces only
 *   ["edges", "vertex"] -> any combination
 * Returns `null` for "auto" so the caller can resolve it per model.
 */
const MODE_ALIASES = {
  all: { vertex: true, edges: true, faces: true },
  edges: { vertex: false, edges: true, faces: false },
  edge: { vertex: false, edges: true, faces: false },
  lines: { vertex: false, edges: true, faces: false },
  vertex: { vertex: true, edges: false, faces: false },
  vertices: { vertex: true, edges: false, faces: false },
  points: { vertex: true, edges: false, faces: false },
  faces: { vertex: false, edges: false, faces: true },
  face: { vertex: false, edges: false, faces: true },
  surface: { vertex: false, edges: false, faces: true },
};

const isAutoMode = (mode) =>
  mode === undefined || mode === null || String(mode).toLowerCase() === "auto";

const parseMode = (mode) => {
  if (isAutoMode(mode)) return null;

  const flags = { vertex: false, edges: false, faces: false };
  const list = Array.isArray(mode) ? mode : [mode];

  for (const entry of list) {
    const name = String(entry).toLowerCase();
    const alias = MODE_ALIASES[name];
    if (!alias) continue;
    flags.vertex ||= alias.vertex;
    flags.edges ||= alias.edges;
    flags.faces ||= alias.faces;
  }

  // Nothing recognised -> draw everything, so the model never disappears.
  if (!flags.vertex && !flags.edges && !flags.faces) return { ...MODE_ALIASES.all };
  return flags;
};

/**
 * Resolve "auto": show faces when the model has face rings (3+ vertices), draw
 * their edges too; otherwise draw the edges, or dots for a point cloud.
 */
const autoMode = (geometry) => ({
  vertex: geometry.faces.length === 0 && geometry.segments.length === 0,
  edges: geometry.faces.length > 0 || geometry.segments.length > 0,
  faces: geometry.faces.length > 0,
});

/** Split a CSS-ish color into { r, g, b } for face tinting. */
const parseColor = (color) => {
  if (typeof color !== "string") return null;
  const value = color.trim();

  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1];
    const full =
      digits.length === 3
        ? digits.split("").map((c) => c + c).join("")
        : digits;
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
    };
  }

  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) {
    return {
      r: clamp(Number(rgb[1]), 0, 255),
      g: clamp(Number(rgb[2]), 0, 255),
      b: clamp(Number(rgb[3]), 0, 255),
    };
  }

  return null;
};

/** Keep angles in (-PI, PI] so spinning for hours never loses precision. */
const wrapAngle = (angle) => (((angle + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI - Math.PI;

/**
 * Rotation matrix for the order Rz * Ry * Rx (roll, then yaw, then pitch).
 * Returns [m00..m22] as a flat array.
 */
const rotationMatrix = (rx, ry, rz) => {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
};

const IDENTITY_MATRIX = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export class Flat3D {
  #canvas = null;
  #ctx = null;
  #size = 0;
  #dpr = 1;
  #options = { ...DEFAULT_OPTIONS };

  // Model data (never modified).
  #points = null;
  #segments = null; // flat [a, b, a, b, ...] list, duplicates removed
  #segmentCache = null; // { connect, count, segments }
  #faces = null; // array of index rings (each >= 3 vertices)
  #faceCache = null; // { connect, faces, segments }
  #cacheKey = null; // { points } reference used to build the camera fit
  #mode = null; // requested flags, or null for "auto"

  // Cached camera setup, derived from the model bounds.
  #center = { x: 0, y: 0, z: 0 };
  #radius = 1;
  #cameraZ = 1;
  #focal = null; // null = needs (re)computing from the current rotation

  // Model rotation (radians).
  #rotation = { x: 0, y: 0, z: 0 };
  #matrix = IDENTITY_MATRIX;
  #transformDirty = true;
  #scale = 1; // uniform size multiplier, applied after the rotation

  #projected = null; // Float64Array of screen [x, y] pairs
  #depths = null; // Float64Array of view-space depth per vertex

  // Animation loop.
  #frame = null;
  #running = false;

  constructor(canvas, size, options) {
    if (canvas !== undefined) this.init(canvas, size, options);
  }

  /**
   * Initialize (or re-initialize) the renderer.
   *
   * @param {string|HTMLCanvasElement} canvas Element or its id.
   * @param {number} size Square canvas size in CSS pixels.
   * @param {string|object} [options] Background color, or an options object.
   * @returns {this}
   */
  init(canvas, size, options = {}) {
    const element =
      typeof canvas === "string" ? document.getElementById(canvas) : canvas;

    if (!element || typeof element.getContext !== "function") {
      throw new TypeError(`Flat3D: canvas "${canvas}" was not found`);
    }

    const pixels = Number(size);
    if (!Number.isFinite(pixels) || pixels <= 0) {
      throw new TypeError("Flat3D: size must be a positive number");
    }

    // Backwards compatible: init(id, size, "gray") still works.
    const overrides =
      typeof options === "string" ? { background: options } : options || {};

    this.#options = { ...DEFAULT_OPTIONS, ...overrides };
    this.#size = pixels;
    this.#canvas = element;

    const ctx = element.getContext("2d");
    if (!ctx) throw new Error("Flat3D: 2d canvas context is not available");
    this.stop();
    this.#ctx = ctx;

    this.#dpr = clamp(
      this.#options.dpr ?? (typeof devicePixelRatio === "number" ? devicePixelRatio : 1),
      1,
      3,
    );

    element.width = Math.round(this.#size * this.#dpr);
    element.height = Math.round(this.#size * this.#dpr);
    element.style.width = `${this.#size}px`;
    element.style.height = `${this.#size}px`;
    element.style.border = this.#options.border || "none";

    this.#cacheKey = null;
    this.#focal = null;
    this.#rotation = { x: 0, y: 0, z: 0 };
    this.#transformDirty = true;
    this.#scale = DEFAULT_OPTIONS.scale;
    this.#mode = parseMode(this.#options.mode);

    if (this.#options.rotation) this.rotate(this.#options.rotation);

    this.clear();
    return this;
  }

  /** Current rotation in radians (copy). */
  get rotation() {
    return { ...this.#rotation };
  }
  /**
   * Set the absolute model rotation, in radians.
   * Accepts (x, y, z) or a single { x, y, z } object.
   */
  rotate(x, y = 0, z = 0) {
    if (x !== null && typeof x === "object") ({ x = 0, y = 0, z = 0 } = x);
    this.#rotation.x = wrapAngle(Number(x) || 0);
    this.#rotation.y = wrapAngle(Number(y) || 0);
    this.#rotation.z = wrapAngle(Number(z) || 0);
    this.#transformDirty = true;
    return this;
  }

  /**
   * Add to the current rotation, in radians — handy for animation:
   * `fd.rotateBy(0, 0.02, 0)` each frame.
   */
  rotateBy(x, y = 0, z = 0) {
    if (x !== null && typeof x === "object") ({ x = 0, y = 0, z = 0 } = x);
    this.#rotation.x = wrapAngle(this.#rotation.x + (Number(x) || 0));
    this.#rotation.y = wrapAngle(this.#rotation.y + (Number(y) || 0));
    this.#rotation.z = wrapAngle(this.#rotation.z + (Number(z) || 0));
    this.#transformDirty = true;
    return this;
  }

  /** Reset the rotation back to the default view. */
  resetRotation() {
    return this.rotate(0, 0, 0);
  }

  /** Current size multiplier (1 = fitted size). */
  getScale() {
    return this.#scale;
  }

  /**
   * Set the model size multiplier, applied on top of the auto-fit:
   * `1` = fitted size, `2` = twice as big, `0.5` = half.
   *
   * Unlike `position.z`, which dollies the model along the view axis, scale
   * changes the size uniformly at the same depth, so the perspective stays the
   * same but the projected size changes.
   *
   * @param {number} value Positive multiplier (must be > 0).
   * @returns {this}
   */
  scale(value) {
    const multiplier = Number(value);
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      throw new TypeError("Flat3D: scale must be a positive number");
    }
    this.#scale = multiplier;
    return this;
  }

  /** Multiply the current scale — handy for animation: `fd.scaleBy(delta * 0.5)`. */
  scaleBy(factor) {
    const multiplier = Number(factor);
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      throw new TypeError("Flat3D: scaleBy expects a positive number");
    }
    this.#scale *= multiplier;
    return this;
  }

  /** Reset the scale back to 1 (fitted size). */
  resetScale() {
    this.#scale = 1;
    return this;
  }

  /** True while the animation loop started by `animate()` is running. */
  get animating() {
    return this.#running;
  }

  /**
   * Run a callback on every animation frame. The callback receives
   * `{ time, delta, frame }` in seconds / frame count and is expected to
   * update the scene and call `draw()` itself:
   *
   *   fd.animate(({ delta }) => {
   *     fd.rotateBy(0, delta * 0.8, 0);
   *     fd.draw(position, viewPort, points, edges);
   *   });
   *
   * `delta` is clamped to 0.1s so returning to a background tab does not
   * teleport the model. Calling `animate()` again restarts the loop.
   *
   * @param {(state: {time:number, delta:number, frame:number}) => void} callback
   * @returns {this}
   */
  animate(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("Flat3D: animate() expects a callback function");
    }
    if (typeof requestAnimationFrame !== "function") {
      throw new Error("Flat3D: animate() requires requestAnimationFrame");
    }

    this.stop();

    const start = performance.now();
    let last = start;
    let frame = 0;
    this.#running = true;

    const loop = (now) => {
      if (!this.#running) return;
      const delta = Math.min((now - last) / 1000, 0.1);
      const time = (now - start) / 1000;
      last = now;

      try {
        callback({ time, delta, frame });
      } catch (error) {
        this.#running = false;
        this.#frame = null;
        throw error;
      }

      frame++;
      if (this.#running) this.#frame = requestAnimationFrame(loop);
    };

    this.#frame = requestAnimationFrame(loop);
    return this;
  }

  /** Stop the animation loop started by `animate()` (safe to call twice). */
  stop() {
    if (this.#frame !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.#frame);
    }
    this.#frame = null;
    this.#running = false;
    return this;
  }

  /** Set the stroke color. */
  color(color) {
    this.#options.color = color;
    return this;
  }

  /** Set the stroke width in CSS pixels. */
  lineWidth(width) {
    const value = Number(width);
    if (!Number.isFinite(value) || value <= 0) {
      throw new TypeError("Flat3D: lineWidth must be a positive number");
    }
    this.#options.lineWidth = value;
    return this;
  }

  /**
   * Choose what gets drawn.
   *
   * @param {"auto"|"all"|"edges"|"vertex"|"faces"|Array<string>} mode
   *   `"auto"` (default) = faces + their edges when the model has polygon
   *   rings, edges for line models, dots for point clouds; `"edges"` = classic
   *   wireframe, `"vertex"` = dots only, `"faces"` = filled polygons only,
   *   `"all"` = everything, or an array such as `["edges", "vertex"]`.
   * @returns {this}
   */
  mode(mode) {
    this.#options.mode = mode;
    this.#mode = parseMode(mode);
    return this;
  }

  /** Current display flags: `{ vertex, edges, faces }` (resolved for "auto"). */
  getMode() {
    if (this.#mode) return { ...this.#mode };
    return autoMode({
      segments: this.#segments || EMPTY_SEGMENTS,
      faces: this.#faces || EMPTY_FACES,
    });
  }

  /**
   * Project and draw the model.
   *
   * @param {{x?:number,y?:number,z?:number}} [position] `x`/`y` = pixel offset
   *   from the canvas center; `z` = depth offset along the view axis in world
   *   units (positive moves the model towards the camera, so it looks bigger).
   * @param {{x:number,y:number}} [viewPort] Pixel pan applied after projection.
   * @param {Array<[number,number,number]>} points Vertex positions in world space.
   * @param {Array<Array<number>>} strokeConnect Vertices per edge/outline loop.
   * @returns {this}
   */
  draw(position, viewPort, points, strokeConnect) {
    if (!this.#ctx) {
      throw new Error("Flat3D: call init() before draw()");
    }
    if (!Array.isArray(points) || !Array.isArray(strokeConnect)) {
      throw new TypeError(
        "Flat3D: draw(position, viewPort, points[], strokeConnect[]) expected",
      );
    }

    this.#prepare(points, strokeConnect);

    const pos = position || { x: 0, y: 0 };
    const view = viewPort || { x: 0, y: 0 };
    const originX = this.#size / 2 + (Number(pos.x) || 0);
    const originY = this.#size / 2 + (Number(pos.y) || 0);
    const panX = Number(view.x) || 0;
    const panY = Number(view.y) || 0;
    // Rotation and (optionally) the camera fit only change when something moved.
    if (this.#transformDirty) {
      this.#matrix = rotationMatrix(
        this.#rotation.x,
        this.#rotation.y,
        this.#rotation.z,
      );
      this.#transformDirty = false;
      if (this.#options.autoFit) this.#focal = null;
    }
    if (this.#focal === null) this.#fit();

    // position.z dollies the model along the view axis (world units, + = closer).
    // Clamped so the bounding sphere can never reach or pass the camera.
    const maxDolly = Math.max(0, this.#cameraZ - this.#radius * 1.25);
    const dolly = Math.min(Number(pos.z) || 0, maxDolly);

    this.clear();

    // Project every vertex exactly once: rotate around the model center, then
    // apply the perspective divide.
    const { x: cx, y: cy, z: cz } = this.#center;
    const cameraZ = this.#cameraZ;
    const focal = this.#focal;
    const projected = this.#projected;
    const depths = this.#depths;
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = this.#matrix;
    const scale = this.#scale;

    for (let i = 0; i < this.#points.length; i++) {
      const point = this.#points[i];
      const dx = point[0] - cx;
      const dy = point[1] - cy;
      const dz = point[2] - cz;
      const rx = (m0 * dx + m1 * dy + m2 * dz) * scale;
      const ry = (m3 * dx + m4 * dy + m5 * dz) * scale;
      const rz = (m6 * dx + m7 * dy + m8 * dz) * scale;
      // Guard against zero/negative depth: keeps perspective finite.
      const depth = Math.max(cameraZ - rz - dolly, MIN_DEPTH);
      projected[i * 2] = originX + (rx * focal) / depth - panX;
      projected[i * 2 + 1] = originY - (ry * focal) / depth - panY;
      depths[i] = cameraZ - rz - dolly;
    }

    const ctx = this.#ctx;
    const mode =
      this.#mode ||
      autoMode({ segments: this.#segments, faces: this.#faces });
    const color = this.#options.color;
    const lineWidth = this.#options.lineWidth;

    // 1. Faces first so edges and vertices draw on top of them.
    if (mode.faces) this.#drawFaces(projected, depths, ctx);

    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 2. Edges: all segments share a single path, so this is one stroke() call.
    if (mode.edges) {
      const segments = this.#segments;
      ctx.beginPath();
      for (let i = 0; i < segments.length; i += 2) {
        const a = segments[i] * 2;
        const b = segments[i + 1] * 2;
        ctx.moveTo(projected[a], projected[a + 1]);
        ctx.lineTo(projected[b], projected[b + 1]);
      }
      ctx.stroke();
    }

    // 3. Vertices last: one filled dot per projected point.
    if (mode.vertex) {
      const radius = Math.max(0.5, Number(this.#options.vertexSize) || 0);
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < projected.length; i += 2) {
        // Skip points behind the camera: the projection is clamped there.
        if (depths[i / 2] <= MIN_DEPTH * 1.001) continue;
        const x = projected[i];
        const y = projected[i + 1];
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TWO_PI);
      }
      ctx.fill();
    }

    return this;
  }

  /**
   * Fill the face polygons. Faces are painter-sorted back-to-front because the
   * canvas has no depth buffer; back-facing polygons are skipped when `cull`.
   * Face fill defaults to a translucent version of the stroke color.
   */
  #drawFaces(projected, depths, ctx) {
    const faces = this.#faces;
    if (faces.length === 0) return;

    const stroke = this.#options.faceStroke ? this.#options.color : null;
    const fill = this.#faceFill();

    // Painter's algorithm: the face centre depth decides the drawing order.
    const order = [];
    for (let i = 0; i < faces.length; i++) {
      const face = faces[i];
      let depth = 0;
      let area2 = 0;
      for (let j = 0; j < face.length; j++) {
        const k = (j + 1) % face.length;
        const ax = projected[face[j] * 2];
        const ay = projected[face[j] * 2 + 1];
        const bx = projected[face[k] * 2];
        const by = projected[face[k] * 2 + 1];
        area2 += ax * by - bx * ay; // twice the signed screen-space area
        depth += depths[face[j]];
      }
      order.push({ face, depth: depth / face.length, area2 });
    }
    order.sort((a, b) => b.depth - a.depth); // far first

    if (stroke) {
      ctx.lineWidth = this.#options.lineWidth;
      ctx.strokeStyle = stroke;
      ctx.lineJoin = "round";
    }
    ctx.fillStyle = fill;

    for (const { face, area2 } of order) {
      // Screen-space signed area < 0 means the polygon faces away (consistent
      // counter-clockwise winding). Skipped only when culling is enabled.
      if (this.#options.cull && area2 >= 0) continue;

      ctx.beginPath();
      ctx.moveTo(projected[face[0] * 2], projected[face[0] * 2 + 1]);
      for (let j = 1; j < face.length; j++) {
        ctx.lineTo(projected[face[j] * 2], projected[face[j] * 2 + 1]);
      }
      ctx.closePath();
      ctx.fill();
      if (stroke) ctx.stroke();
    }
  }

  /** Resolve the face fill color (explicit `faceStyle` or a tinted stroke). */
  #faceFill() {
    if (this.#options.faceStyle) return this.#options.faceStyle;

    const opacity = clamp(Number(this.#options.faceOpacity) || 0, 0, 1);
    const rgb = parseColor(this.#options.color);
    if (rgb) return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})`;
    return `rgba(128, 128, 128, ${opacity})`;
  }

  /** Clear the canvas (restoring the background color, if any). */
  clear() {
    if (!this.#ctx) return this;

    const ctx = this.#ctx;
    const width = this.#canvas.width;
    const height = this.#canvas.height;

    // Work in device pixels so the transform never leaves a half-cleared canvas.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (this.#options.background) {
      ctx.fillStyle = this.#options.background;
      ctx.fillRect(0, 0, width, height);
    }

    // Draw in CSS pixels from here on.
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    return this;
  }

  /** Force the geometry cache to be rebuilt (after mutating the arrays in place). */
  rebuild() {
    this.#cacheKey = null;
    this.#segmentCache = null;
    this.#focal = null;
    return this;
  }

  #prepare(points, strokeConnect) {
    // The edge list only depends on the indices, so it can be reused while the
    // vertices change (for example when animating with a fresh array per frame).
    const geometry = points.length
      ? this.#cachedGeometry(strokeConnect, points.length)
      : { segments: EMPTY_SEGMENTS, faces: EMPTY_FACES };

    this.#segments = geometry.segments;
    this.#faces = geometry.faces;

    if (this.#cacheKey && this.#cacheKey.points === points) return;

    const count = points.length;
    if (count === 0) {
      this.#points = points;
      this.#projected = new Float64Array(0);
      this.#depths = new Float64Array(0);
      this.#center = { x: 0, y: 0, z: 0 };
      this.#cameraZ = 1;
      this.#radius = 1;
      this.#focal = null;
      this.#cacheKey = { points };
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < count; i++) {
      const point = points[i];
      if (!point || point.length < 3) {
        throw new TypeError(`Flat3D: points[${i}] must be [x, y, z]`);
      }
      const x = point[0];
      const y = point[1];
      const z = point[2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new TypeError(`Flat3D: points[${i}] must contain finite numbers`);
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }

    const center = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      z: (minZ + maxZ) / 2,
    };

    // Bounding-sphere radius drives the camera distance.
    let radius = 0;
    for (let i = 0; i < count; i++) {
      const point = points[i];
      const distance = Math.hypot(
        point[0] - center.x,
        point[1] - center.y,
        point[2] - center.z,
      );
      if (distance > radius) radius = distance;
    }
    if (!(radius > 0)) radius = 1;

    const cameraZ = radius * this.#options.cameraDistance;

    this.#points = points;
    this.#center = center;
    this.#radius = radius;
    this.#cameraZ = cameraZ;
    this.#focal = null; // recomputed by #fit() for the current rotation
    if (!this.#projected || this.#projected.length !== count * 2) {
      this.#projected = new Float64Array(count * 2);
    }
    if (!this.#depths || this.#depths.length !== count) {
      this.#depths = new Float64Array(count);
    }
    this.#cacheKey = { points };
  }

  /**
   * Fit the rotated model into `fill` of the canvas (aspect preserved) by
   * choosing the focal length. Runs only when the rotation or model changes.
   */
  #fit() {
    const count = this.#points ? this.#points.length : 0;
    if (count === 0) {
      this.#focal = this.#size;
      return;
    }

    const { x: cx, y: cy, z: cz } = this.#center;
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = this.#matrix;
    const cameraZ = this.#cameraZ;
    let extent = 0;

    for (let i = 0; i < count; i++) {
      const point = this.#points[i];
      const dx = point[0] - cx;
      const dy = point[1] - cy;
      const dz = point[2] - cz;
      const rz = m6 * dx + m7 * dy + m8 * dz;
      const depth = Math.max(cameraZ - rz, MIN_DEPTH);
      const ex = Math.abs((m0 * dx + m1 * dy + m2 * dz) / depth);
      const ey = Math.abs((m3 * dx + m4 * dy + m5 * dz) / depth);
      if (ex > extent) extent = ex;
      if (ey > extent) extent = ey;
    }

    const fill = clamp(this.#options.fill, 0.01, 1);
    this.#focal = extent > 0 ? ((this.#size * fill) / 2) / extent : this.#size;
  }

  #cachedGeometry(strokeConnect, count) {
    const cache = this.#segmentCache;
    if (cache && cache.connect === strokeConnect && cache.count === count) {
      return cache.geometry;
    }
    const geometry = this.#buildGeometry(strokeConnect, count);
    this.#segmentCache = { connect: strokeConnect, count, geometry };
    return geometry;
  }

  /**
   * Flatten the connection rings into a single segment list, and keep every
   * ring with three or more vertices as a closed face polygon.
   *
   * Faces are filled; their outline edges are added to the segment list only
   * when they are not already covered by another ring, so an indexed mesh can
   * pass just its face loops and still get edges in `"edges"` / `"all"` mode.
   */
  #buildGeometry(strokeConnect, count) {
    const segments = [];
    const faces = [];
    const seenEdges = new Set();
    const seenFaces = new Set();

    for (let ringIndex = 0; ringIndex < strokeConnect.length; ringIndex++) {
      const ring = strokeConnect[ringIndex];
      if (!Array.isArray(ring) || ring.length < 2) continue;

      const valid = [];
      for (let i = 0; i < ring.length; i++) {
        const index = ring[i];
        if (!this.#isValidIndex(index, count)) {
          console.warn(
            `Flat3D: strokeConnect[${ringIndex}] contains an out-of-range index (${index}); ring skipped`,
          );
          valid.length = 0;
          break;
        }
        valid.push(index);
      }
      if (valid.length < 2) continue;

      // A ring with >= 3 unique vertices is a polygon face.
      if (valid.length >= 3) {
        const key = valid.slice().sort((a, b) => a - b).join(",");
        if (!seenFaces.has(key)) {
          seenFaces.add(key);
          faces.push(valid.slice());
        }
      }

      for (let i = 0; i < valid.length; i++) {
        const a = valid[i];
        const b = valid[(i + 1) % valid.length];
        if (a === b) continue;
        const key = a < b ? a * count + b : b * count + a;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        segments.push(a, b);
      }
    }

    return { segments, faces };
  }

  #isValidIndex(index, count) {
    return Number.isInteger(index) && index >= 0 && index < count;
  }
}
