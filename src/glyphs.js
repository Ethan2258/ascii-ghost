// The glyph layer on the GPU: every character of a frame in one WebGL draw call, on a transparent
// canvas that the scene then lays over its 2D picture. Two thousand fillText calls cost about
// 2 ms of the page's thread and 2 ms of the GPU process a frame; this costs a tenth of that.
//
// The characters are not redrawn in some other way: a small atlas holds each one exactly as the
// browser's own fillText rasterises it, at every sub-pixel offset the grid puts it at, and in
// eight shades from black to white, because browsers thicken dark text and thin pale text.
//
// Only where it pays: glyphLayer() returns null without a real GPU, and outside Chromium, whose
// 2D canvas takes a WebGL canvas without copying it back to main memory. The scene then draws the
// same characters with fillText.

const SHADES = 8; // the browser picks its text contrast from the top three bits of the luminance
const STEP = 8; // sub-pixel offsets are kept to an eighth of a pixel; the browser itself uses a quarter
const BYTES = 8; // per character: x, y (int16), atlas column, atlas row within a shade, colour, vignette

const VERTEX = `#version 300 es
layout(location = 0) in vec2 at;
layout(location = 1) in uvec4 what;
uniform vec2 screen, tile, atlas;
uniform float rows;
uniform vec4 colours[64], edge;
flat out vec4 colour;
out vec2 uv;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = (at + corner * tile) / screen * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  colour = colours[what.z];
  float shade = floor(dot(floor(colour.rgb * 255.0 + 0.5), vec3(0.2126, 0.7152, 0.0722)) / 32.0);
  colour.rgb = mix(colour.rgb, edge.rgb, float(what.w) / 255.0 * edge.a);
  uv = (vec2(float(what.x), shade * rows + float(what.y)) + corner) * tile / atlas;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
flat in vec4 colour;
in vec2 uv;
uniform sampler2D glyphs;
out vec4 result;
void main() {
  float a = texture(glyphs, uv).a * colour.a;
  result = vec4(colour.rgb * a, a);
}`;

/** Offsets of the cell centres along one axis, in device pixels: whole part and atlas variant. */
function offsets(count, size) {
  const whole = new Int16Array(count), variant = new Uint8Array(count), seen = [];
  for (let i = 0; i < count; i++) {
    const p = Math.round((i + 0.5) * size * STEP), f = ((p % STEP) + STEP) % STEP;
    let v = seen.indexOf(f);
    if (v < 0) v = seen.push(f) - 1;
    whole[i] = (p - f) / STEP; variant[i] = v;
  }
  return { whole, variant, parts: seen.map((f) => f / STEP) };
}

export function glyphLayer() {
  if (!navigator.userAgentData) return null; // Chromium only (and only in a secure context)
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
  if (!gl) return null;

  let program = null, linked = false, ready = false, lost = false, at = {}, grid = null, data = null, view = null, bytes = null;
  const colours = new Float32Array(64 * 4);

  /** Send the shaders off to be compiled; asking how it went, in link(), waits for it. */
  function start() {
    const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
    program = gl.createProgram(); linked = false;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
  }
  function link() {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    at = Object.fromEntries(["screen", "tile", "atlas", "rows", "colours", "edge"].map((n) => [n, gl.getUniformLocation(program, n)]));
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.SHORT, false, BYTES, 0); gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_BYTE, BYTES, 4); gl.vertexAttribDivisor(1, 1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    return (linked = true);
  }
  start();

  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; ready = false; });
  canvas.addEventListener("webglcontextrestored", () => { lost = false; start(); if (grid) setup(grid); });

  /** Lay out for a grid: { width, height (device pixels), dpr, cols, rows, cw, ch, font, chars }. */
  function setup(g) {
    grid = g; ready = false;
    if (lost || !(linked || link())) return;
    const x = offsets(g.cols, g.cw * g.dpr), y = offsets(g.rows, g.ch * g.dpr);
    const a = document.createElement("canvas"), c = a.getContext("2d");
    c.font = g.font;
    let wide = g.cw;
    for (const s of g.chars) wide = Math.max(wide, c.measureText(s).width);
    const tw = Math.ceil(wide * g.dpr) + 4, th = Math.ceil(g.ch * g.dpr) + 6;
    a.width = tw * g.chars.length * x.parts.length; a.height = th * y.parts.length * SHADES;
    if (Math.max(a.width, a.height, g.width, g.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return;
    c.font = g.font; c.textAlign = "center"; c.textBaseline = "middle"; // sizing the canvas reset them
    const mx = tw >> 1, my = th >> 1;
    for (let s = 0; s < SHADES; s++) {
      const v = Math.round((s / (SHADES - 1)) * 255);
      c.fillStyle = `rgb(${v},${v},${v})`;
      y.parts.forEach((fy, r) => [...g.chars].forEach((char, n) => x.parts.forEach((fx, q) => {
        c.setTransform(g.dpr, 0, 0, g.dpr, (n * x.parts.length + q) * tw + mx + fx, (s * y.parts.length + r) * th + my + fy);
        c.fillText(char, 0, 0);
      })));
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a);
    canvas.width = g.width; canvas.height = g.height;
    gl.viewport(0, 0, g.width, g.height);
    gl.uniform2f(at.screen, g.width, g.height);
    gl.uniform2f(at.tile, tw, th);
    gl.uniform2f(at.atlas, a.width, a.height);
    gl.uniform1f(at.rows, y.parts.length);
    for (let i = 0; i < g.cols; i++) x.whole[i] -= mx;
    for (let j = 0; j < g.rows; j++) y.whole[j] -= my;
    grid.x = x; grid.y = y;
    data = new ArrayBuffer(g.cols * g.rows * BYTES); view = new Int16Array(data); bytes = new Uint8Array(data);
    ready = gl.getError() === gl.NO_ERROR;
  }

  /** Draw n characters: cell[m] on the grid, char[m] an index into chars, colour[m] into palette
   *  ([r, g, b, a] each, 0..255 and 0..1). shade is how far each cell lies in the vignette (0..255),
   *  edge the colour that has there. Returns the canvas, or null if it cannot draw. */
  function draw(n, cell, char, colour, palette, shade, edge) {
    if (!usable()) return null;
    const { cols, x, y } = grid, variants = x.parts.length;
    for (let m = 0, h = 0, b = 4; m < n; m++, h += 4, b += BYTES) {
      const k = cell[m], j = (k / cols) | 0, i = k - j * cols;
      view[h] = x.whole[i]; view[h + 1] = y.whole[j];
      bytes[b] = char[m] * variants + x.variant[i]; bytes[b + 1] = y.variant[j]; bytes[b + 2] = colour[m]; bytes[b + 3] = shade[k];
    }
    for (let p = 0; p < palette.length; p++) {
      const c = palette[p];
      colours[p * 4] = (c[0] | 0) / 255; colours[p * 4 + 1] = (c[1] | 0) / 255; colours[p * 4 + 2] = (c[2] | 0) / 255; colours[p * 4 + 3] = c[3];
    }
    gl.uniform4fv(at.colours, colours);
    gl.uniform4f(at.edge, edge[0] / 255, edge[1] / 255, edge[2] / 255, edge[3]);
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(data, 0, n * BYTES), gl.STREAM_DRAW);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    return canvas;
  }

  /** Give the GPU memory and the context back. */
  function free() {
    ready = false; lost = true; grid = data = view = bytes = null;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    canvas.width = canvas.height = 0;
  }

  /** Can it draw right now? */
  const usable = () => ready && !gl.isContextLost();

  return { setup, draw, free, get ready() { return usable(); } };
}
