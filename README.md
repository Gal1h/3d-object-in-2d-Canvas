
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
  autoFit: true,       // refit the camera while rotating (false = constant scale)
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

Animate with the built-in loop — the callback receives `{ time, delta, frame }`
(seconds and frame count) and draws by itself:

```javascript
const points = [ /* ... */ ];
const edges  = [ /* ... */ ];
const position = { x: 0, y: 0 };
const viewport = { x: 0, y: 0 };

fd.animate(({ delta }) => {
  fd.rotateBy(0, delta * 0.8, 0);        // 0.8 rad/s around the vertical axis
  fd.draw(position, viewport, points, edges);
});

fd.stop(); // later, or from inside the callback
```

With `autoFit: true` (default) the camera refits on every angle so the model
always fills the canvas — the silhouette therefore changes size slightly while
spinning. Set `autoFit: false` for a constant scale (at the cost of some
clipping at extreme angles, lower `fill` if needed).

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

```javascript
fd.animate(({ time, delta }) => {
  fd.rotateBy(0, delta * 0.8, 0);            // constant speed
  fd.draw({ x: 0, y: 0, z: Math.sin(time) }, { x: 0, y: 0 }, points, edges);
});

fd.animating;   // true while the loop runs
fd.stop();      // cancel it (safe to call twice)
```

Calling `animate()` again restarts the loop and resets `time`. `init()` stops it
too, and if the callback throws the loop stops and the error propagates.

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
