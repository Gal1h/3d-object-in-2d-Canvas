
# Flat3D

Tools for HTML canvas that can make 3D view object in 2D
    
## Function

| Method             | Description                                                                |
| ----------------- | ------------------------------------------------------------------ |
| init() | initialize canvas ID, size, and background color |
| color() | set line color |
| lineWidth() | set line width in pixels |
| rotate() | set the model rotation in radians: `rotate(x, y, z)` or `rotate({x, y, z})` |
| rotateBy() | add to the current rotation (animation) |
| resetRotation() | back to the default view |
| animate() | run a callback on every frame: `animate(({ time, delta, frame }) => ...)` |
| stop() | stop the animation loop |
| draw() | generate the object |
| clear() | clear the canvas |
| rebuild() | recompute geometry after changing the arrays in place |
| mode() | choose what's drawn: `"auto"`, `"edges"`, `"vertex"`, `"faces"`, `"all"`, or an array |
| getMode() | read the resolved `{ vertex, edges, faces }` flags |
| scale() | set the model size multiplier: `scale(2)` = twice as big (1 = fitted) |
| scaleBy() | multiply the current scale (animation) |
| resetScale() | back to the fitted size (1) |
| getScale() | read the current size multiplier |

`draw()` clears the canvas before drawing, never modifies the coordinates you
pass in, and can therefore be called every frame (animation, rotation, ...).
The object is automatically centred and scaled to fit the canvas.

## Options

`init()` also accepts an options object instead of a background color:

```javascript
fd.init("canvasID", 500, {
  background: "gray",  // fill color, null = transparent
  color: "lime",       // stroke color
  lineWidth: 1,        // stroke width in pixels
  border: "3px white solid", // canvas border, null = none
  dpr: null,           // null = window.devicePixelRatio (keeps it sharp on HiDPI)
  fill: 0.9,           // how much of the canvas the model fills (0..1)
  cameraDistance: 2.5, // camera distance, in units of the model radius
  rotation: null,      // initial rotation in radians: { x, y, z }
  autoFit: true,       // refit the camera on every draw (false = fixed scale,
                       // fitted once; better for turntable animations)
  scale: 1,            // model size multiplier on top of the auto-fit
  mode: "auto",        // "auto" | "all" | "edges" | "vertex" | "faces"
  vertexSize: 3,       // vertex dot radius (CSS px)
  faceStyle: null,     // CSS fill for faces (null = translucent stroke color)
  faceOpacity: 0.25,   // alpha used when faceStyle is null
  faceStroke: true,    // also outline faces with color / lineWidth
  cull: true,          // skip back-facing polygons (needs consistent winding)
});
```

## Rotation

Rotate around the model center. Angles are in radians, applied in `x` (pitch),
`y` (yaw) and `z` (roll) order, and always wrapped to `-PI..PI`.

```javascript
fd.rotate(0, Math.PI / 4, 0);   // absolute: 45 deg yaw
fd.rotate({ x: 0, y: 0, z: 0 }); // same thing, object form
fd.resetRotation();
```

Rotation only describes the orientation; to make it move, use `animate()` (see
[Animation](#animation)).

Many exported models are Z-up (Blender). To view one upright:

```javascript
fd.rotate(-Math.PI / 2, 0, 0); // tip the model so Z becomes screen-up
```

## Animation

`animate(callback)` starts a `requestAnimationFrame` loop. The callback gets:

| Field | Unit | Description |
| --- | --- | --- |
| `time` | seconds | time since the loop started |
| `delta` | seconds | time since the previous frame, clamped to `0.1` (returning from a background tab will not teleport the model) |
| `frame` | count | frame index, starting at `0` |

A turntable — the model spins around its vertical axis at a constant speed:

```javascript
const position = { x: 0, y: 0 };
const viewport = { x: 0, y: 0 };

function spin({ delta }) {
  fd.rotateBy(0, delta * 0.8, 0);   // 0.8 rad/s ~ 7.8 s per turn
  fd.draw(position, viewport, points, edges);
}

fd.animate(spin);
```

`draw()` clears the canvas itself, so the callback only has to draw.
`fd.animating` tells whether the loop is running; `stop()` cancels it (safe to
call twice). Pause and resume — for example on click:

```javascript
document.getElementById("canvasID").addEventListener("click", () => {
  if (fd.animating) fd.stop();
  else fd.animate(spin);
});
```

Calling `animate()` again restarts the loop and resets `time`. `init()` stops it
too, and if the callback throws the loop stops and the error propagates.

### Stable turntable

With `autoFit: true` (default) the camera is refitted on every angle: the model
is kept touching the `fill` boundary, so an asymmetric model appears to breathe
(one side stays pinned while the other recedes). For a turntable use
`autoFit: false` — the camera stays fixed, the model keeps a constant screen
height, and only its real silhouette changes as it turns:

```javascript
fd.init("canvasID", 500, { background: "white", autoFit: false });
```

The fit is taken once, at the first draw, so set your `rotation` before drawing
(or call `rebuild()` after changing it) to refit at that orientation.

See [`example-spin.html`](example-spin.html) for a complete, runnable rotating
globe with click-to-pause.

## Position

`position` is the first argument of `draw()`:

| Key | Unit | Effect |
| --- | --- | --- |
| `position.x`, `position.y` | pixels | shift the model away from the canvas center |
| `position.z` | world units (same as `points`) | dolly along the view axis: positive moves the model towards the camera (bigger with stronger perspective), negative away (smaller) |

```javascript
fd.draw({ x: 40, y: -20, z: 0.5 }, { x: 0, y: 0 }, points, edges);
```

`position.z` is applied *after* the auto-fit, so it behaves like a real dolly
and can push the model past `fill` or out of the canvas. It is clamped so the
model can never reach the camera (about `cameraDistance - 1.25 * radius`).
`viewPort` pans the projected result, in pixels.

## Scale

`scale()` sets a size multiplier on top of the auto-fit, without changing the
depth, so the model grows/shrinks uniformly and perspective is unaffected:

```javascript
fd.scale(1.5);        // 1.5x the fitted size
fd.scaleBy(0.1);      // relative, handy in animate()
fd.resetScale();      // back to 1 (fitted)
fd.getScale();        // current value
```

Unlike `position.z`, which dollies the model towards the camera (changing
perspective and risking the near plane), `scale` keeps the same distance and
only multiplies the projected size — good for pulsing, pop-in or UI markers.

## Display modes

`mode()` chooses which primitives are drawn. The same `strokeConnect` data is
interpreted as **edges** (rings with 2 vertices) and **faces** (rings with 3+
vertices):

| Mode | Draws |
| --- | --- |
| `"auto"` (default) | faces + their outline when the model has polygon rings, plain edges for line models, dots for a point cloud |
| `"edges"` | lines only — the classic wireframe |
| `"vertex"` | one dot per projected vertex (`vertexSize` px) |
| `"faces"` | filled, depth-sorted polygons (back-face culling on by default) |
| `"all"` | faces + edges + vertices |
| `["edges", "vertex"]` | any combination |

```javascript
fd.mode("edges");            // wireframe
fd.mode("faces");            // solid-ish look
fd.mode("vertex");           // scatter plot of the vertices
fd.mode(["edges", "vertex"]); // wireframe with dots on the joints
fd.getMode();                // { vertex, edges, faces } (resolved)
```

Faces are painter-sorted back-to-front and, when `cull: true`, back-facing
polygons are skipped using their screen-space winding — so give your polygons
a consistent counter-clockwise order when seen from outside. Face fill defaults
to a translucent tint of `color`; override it with `faceStyle` and
`faceOpacity`, and turn the outline off with `faceStroke: false`. `"auto"`
keeps existing line-only models (like the Doom demo) rendering exactly as
before.

## Usage/Examples

HTML
```html
<canvas id="cont"> </canvas> <!--your canvas-->
<script type="module" src="script.js"></script> <!--use import here--> 
```

JavaScript
```javascript
import {Flat3D} from 'https://cdn.jsdelivr.net/npm/flat3d@1.1.6'
```

```javascript
const fd = new Flat3D
fd.init("canvasID", 1000, "gray");    //initialize (canvas ID, size, color)
fd.color("lime");   //set line color

fd.draw(
  { x: -200, y: 100 }, //position
  { x: 300, y: 0 }, //viewport
  [
    [-0.3, 0.3, 0.11],  //vertex coordinates
    [0.3, 0.3, 0.11],
    [0.3, -0.3, 0.11],
    [-0.3, -0.3, 0.11],

    [-0.3, 0.3, 0.22],
    [0.3, 0.3, 0.22],
    [0.3, -0.3, 0.22],
    [-0.3, -0.3, 0.22],

    [0.3, 0.7, 0.2],
    [-0.3, 0.7, 0.2],
  ],
  [
    [0, 1, 2, 3],   //line connection per index
    [4, 5, 6, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
    [8, 9],
    [1, 8, 5],
    [0, 9, 4],
  ],
);
```

## Install via NPM

```bash
npm install flat3d
```
