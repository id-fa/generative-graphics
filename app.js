'use strict';
/*
 * generative-graphics — LLM が SVG 相当の宣言型プリミティブで絵を描くためのキャンバス。
 * コア（TOOLS）はトランスポート非依存で、以下の3経路から同じものを呼べる:
 *   1. WebMCP        : document.modelContext.registerTool
 *   2. JS ブリッジ    : window.gg.call(name, args)   （DevTools 系エージェント向け）
 *   3. 手動貼り付け   : 画面右の入力欄に JSON / SVG を貼る
 */

const NS = 'http://www.w3.org/2000/svg';
const STORE_KEY = 'generative-graphics:v1';
const FORMAT = 'generative-graphics/1';
const ID_RE = /^[A-Za-z][\w-]{0,63}$/;

const ALLOWED = new Set([
  'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'defs', 'use', 'symbol', 'marker',
  'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite',
  'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
  'feTurbulence', 'feDisplacementMap', 'title', 'desc',
]);

// 属性値の中で使ってよい CSS 関数。これ以外（image-set(), image(), src() など）は外部読み込みの抜け道になる
const SAFE_FUNCS = new Set([
  'url', 'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix',
  'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'rotate', 'skew', 'skewx', 'skewy', 'matrix',
  'calc', 'min', 'max', 'clamp', 'var',
  'blur', 'brightness', 'contrast', 'drop-shadow', 'grayscale', 'hue-rotate', 'invert', 'opacity', 'saturate', 'sepia',
  'polygon', 'circle', 'ellipse', 'inset', 'path',
]);
const LIMITS = {
  fragment: 200_000,       // 1 断片の文字数
  total: 2_000_000,        // 全レイヤー + 全パーツの合計文字数（これを超えると 1 操作が数百 ms 以上になる）
  items: 100,              // レイヤー数・パーツ数
  rendered: 20_000,        // <use> 展開後の要素数
  historyEntries: 1000,    // 操作ログの件数
  historyChars: 1_500_000, // 操作ログの合計文字数（自動保存が localStorage の約 5MB に収まるように）
  fileBytes: 8_000_000,    // 読み込む作品 JSON のバイト数（ファイル・URL とも。パースする前に弾く）
};

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- state

function fresh(o = {}) {
  return {
    format: FORMAT,
    title: o.title || 'untitled',
    width: o.width || 800,
    height: o.height || 600,
    background: o.background || '#ffffff',
    author: '',
    notes: '',
    parts: [],   // [{name, svg}]   -> <defs><g id=name>
    layers: [],  // [{id, svg}]     -> <g id=id>, 配列の後ろほど手前
    history: [], // [{t, tool, args}] 再現用の操作ログ
    historyTruncated: false, // 上限超過で古いログを捨てたら true（ログだけでは再現できない）
  };
}

let state = fresh();
let showGrid = false;
// ?url= で開いた作品の URL。空でなければ閲覧専用で、保存も書き込み系ツールも止める
let viewOnly = '';
let asking = false;
let lastDiag = { layers: [], parts: [], warnings: [] };

// ---------------------------------------------------------------- sanitize

function sanitize(src, what) {
  if (typeof src !== 'string' || !src.trim()) throw new Error(`${what}: "svg" must be a non-empty string of SVG markup.`);
  if (src.length > LIMITS.fragment) throw new Error(`${what}: markup is too large (${src.length} chars, limit ${LIMITS.fragment}). Split it into several layers or reuse parts.`);
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${NS}" xmlns:xlink="http://www.w3.org/1999/xlink">${src}</svg>`, 'image/svg+xml');
  const perr = doc.querySelector('parsererror');
  if (perr) {
    const m = perr.textContent.match(/error on line[\s\S]*?(?=Below|$)/);
    throw new Error(`${what}: XML parse error — ${(m ? m[0] : perr.textContent).trim().slice(0, 240)}. ` +
      'Markup must be well-formed XML (close every tag, quote every attribute, escape & as &amp;).');
  }
  let root = doc.documentElement;
  // <svg>…</svg> 丸ごと渡された場合は中身だけ使う
  if (root.children.length === 1 && root.firstElementChild.localName === 'svg') root = root.firstElementChild;

  const checkUrls = (v, where) => {
    if (/javascript:/i.test(v)) throw new Error(`${what}: "javascript:" is not allowed (${where}).`);
    if (v.includes('\\')) throw new Error(`${what}: backslashes are not allowed in attribute values (${where}).`);
    for (const m of v.matchAll(/([A-Za-z][\w-]*)\(/g)) {
      if (!SAFE_FUNCS.has(m[1].toLowerCase())) throw new Error(`${what}: ${m[1]}() is not allowed in attribute values (${where}). Use plain colours, url(#id) and transform functions.`);
    }
    for (const m of v.matchAll(/url\(([^)]*)\)/gi)) {
      if (!m[1].trim().replace(/^['"]/, '').startsWith('#')) {
        throw new Error(`${what}: external url() is not allowed (${where}). Only url(#id) references work.`);
      }
    }
  };
  const walk = (el) => {
    // コメント・処理命令は不要なので落とす
    for (const n of [...el.childNodes]) if (n.nodeType === 8 || n.nodeType === 7) n.remove();
    for (const c of [...el.children]) {
      const tag = c.localName;
      if (c.namespaceURI !== NS) throw new Error(`${what}: <${c.nodeName}> is not in the SVG namespace. Do not set xmlns on elements.`);
      if (!ALLOWED.has(tag)) {
        throw new Error(`${what}: <${tag}> is not allowed. Allowed elements: ${[...ALLOWED].filter((t) => !t.startsWith('fe')).join(', ')}, fe* filter primitives.`);
      }
      for (const a of [...c.attributes]) {
        const n = a.name.toLowerCase();
        if (n.startsWith('on')) { c.removeAttributeNode(a); continue; }
        if (a.localName === 'href') {
          if (!a.value.startsWith('#')) throw new Error(`${what}: href="${a.value.slice(0, 40)}" is not allowed. Only local references (href="#id") work.`);
          if (a.name !== 'href') { c.removeAttributeNode(a); c.setAttribute('href', a.value); }
          continue;
        }
        checkUrls(a.value, `<${tag} ${a.name}>`);
      }
      walk(c);
    }
  };
  walk(root);
  const ser = new XMLSerializer();
  return [...root.childNodes].map((n) => ser.serializeToString(n)).join('')
    .replaceAll(` xmlns="${NS}"`, '').trim();
}

function checkCanvas({ width, height, background }) {
  for (const [k, v] of [['width', width], ['height', height]]) {
    if (!(typeof v === 'number' && Number.isFinite(v) && v >= 16 && v <= 4096)) throw new Error(`${k} must be a number between 16 and 4096.`);
  }
  if (typeof background !== 'string' || background.length > 64 || !/^[#\w\s.,%()-]+$/.test(background) || /url|image|src/i.test(background)) {
    throw new Error('background must be a plain CSS color such as "#1b2340" or "rgb(20 30 60)".');
  }
}

function checkId(id, label) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new Error(`${label} "${id}" is invalid. Use letters, digits, "-" or "_", starting with a letter (e.g. "sky", "tree-big").`);
  }
  if (id.startsWith('gg-')) throw new Error(`${label} must not start with "gg-" (reserved).`);
}

// ---------------------------------------------------------------- build / render

function niceStep(max) {
  const target = max / 8;
  return [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
}

function gridMarkup(w, h) {
  const step = niceStep(Math.max(w, h));
  const fs = r1(Math.max(w, h) / 60);
  const sw = r1(Math.max(w, h) / 800);
  let out = `<g id="gg-grid" font-family="monospace" font-size="${fs}" pointer-events="none">`;
  const label = (x, y, t, anchor) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" fill="#d0006f" stroke="#fff" stroke-width="${r1(fs * 0.18)}" paint-order="stroke">${t}</text>`;
  for (let x = 0; x <= w; x += step / 2) {
    const major = x % step === 0;
    out += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#d0006f" stroke-width="${major ? sw : sw / 2}" stroke-opacity="${major ? 0.55 : 0.22}"/>`;
    if (major && x > 0 && x < w) out += label(x + fs * 0.2, fs * 1.1, x, 'start');
  }
  for (let y = 0; y <= h; y += step / 2) {
    const major = y % step === 0;
    out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#d0006f" stroke-width="${major ? sw : sw / 2}" stroke-opacity="${major ? 0.55 : 0.22}"/>`;
    if (major && y > 0 && y < h) out += label(fs * 0.2, y - fs * 0.25, y, 'start');
  }
  out += label(fs * 0.2, fs * 1.1, '0,0', 'start');
  return out + '</g>';
}

function buildSvg({ grid = false } = {}) {
  const { width: w, height: h } = state;
  const defs = state.parts.map((p) => `    <g id="${p.name}">${p.svg}</g>`).join('\n');
  const layers = state.layers.map((l) => `  <g id="${l.id}">${l.svg}</g>`).join('\n');
  return `<svg xmlns="${NS}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <title>${esc(state.title)}</title>
  <defs>
${defs}
  </defs>
  <rect id="gg-background" width="${w}" height="${h}" fill="${esc(state.background)}"/>
${layers}
${grid ? gridMarkup(w, h) : ''}</svg>`;
}

function parseSvg(str) {
  return document.importNode(new DOMParser().parseFromString(str, 'image/svg+xml').documentElement, true);
}

function bboxOf(el) {
  try { const b = el.getBBox(); return [r1(b.x), r1(b.y), r1(b.width), r1(b.height)]; } catch { return [0, 0, 0, 0]; }
}

function diagnose(svg) {
  const { width: W, height: H } = state;
  const warnings = [];
  const layers = state.layers.map((l) => {
    const g = [...svg.children].find((c) => c.localName === 'g' && c.id === l.id);
    const bbox = bboxOf(g);
    const [x, y, w, h] = bbox;
    if (w === 0 && h === 0) warnings.push(`Layer "${l.id}" renders nothing (empty bounding box).`);
    else if (x >= W || y >= H || x + w <= 0 || y + h <= 0) warnings.push(`Layer "${l.id}" is entirely outside the ${W}x${H} canvas (bbox x=${x} y=${y} w=${w} h=${h}).`);    return { id: l.id, bbox, elements: g.querySelectorAll('*').length };
  });
  const parts = state.parts.map((p) => {
    const probe = parseSvg(`<svg xmlns="${NS}"><g visibility="hidden"><use href="#${p.name}"/></g></svg>`).firstElementChild;
    svg.appendChild(probe);
    const bbox = bboxOf(probe);
    probe.remove();
    const uses = svg.querySelectorAll(`use[href="#${p.name}"]`).length;
    return { name: p.name, bbox, uses };
  });
  for (const u of svg.querySelectorAll('use')) {
    const ref = (u.getAttribute('href') || '').slice(1);
    if (!ref || !svg.querySelector('#' + CSS.escape(ref))) warnings.push(`<use href="#${ref}"> points to an id that does not exist. Define it with gg_define_part first.`);
  }
  for (const src of [...state.layers, ...state.parts]) {
    for (const m of src.svg.matchAll(/url\(\s*['"]?#([^'")\s]+)/g)) {
      if (!svg.querySelector('#' + CSS.escape(m[1]))) warnings.push(`url(#${m[1]}) in "${src.id || src.name}" points to an id that does not exist; that paint/clip/filter is ignored.`);
    }
  }
  const seen = new Map();
  for (const e of svg.querySelectorAll('[id]')) seen.set(e.id, (seen.get(e.id) || 0) + 1);
  for (const [id, n] of seen) if (n > 1) warnings.push(`id "${id}" is used ${n} times; ids must be unique across the whole drawing.`);
  return { canvas: { width: W, height: H, background: state.background }, layers, parts, warnings: [...new Set(warnings)] };
}

/** <use> の入れ子で描画要素数が指数的に増える入力や循環参照を、描画前に弾く */
function checkBudget(svg) {
  if (state.parts.length > LIMITS.items || state.layers.length > LIMITS.items) throw new Error(`Too many parts or layers (limit ${LIMITS.items} each).`);
  const chars = [...state.parts, ...state.layers].reduce((n, x) => n + x.svg.length, 0);
  if (chars > LIMITS.total) throw new Error(`Drawing would hold ${chars} characters of markup in total (limit ${LIMITS.total}). Simplify paths, round coordinates, or reuse parts.`);
  const byId = new Map();
  for (const e of svg.querySelectorAll('[id]')) if (!byId.has(e.id)) byId.set(e.id, e);
  const memo = new Map();
  const open = new Set();
  const weigh = (el) => {
    if (memo.has(el)) return memo.get(el);
    if (open.has(el)) throw new Error(`Circular <use> reference through id "${el.id || el.localName}". A part must not use itself, directly or indirectly.`);
    open.add(el);
    let n = 1;
    for (const c of el.children) n += weigh(c);
    if (el.localName === 'use') {
      const target = byId.get((el.getAttribute('href') || '').slice(1));
      if (target) n += weigh(target);
    }
    open.delete(el);
    memo.set(el, n);
    return n;
  };
  let total = 0;
  for (const c of svg.children) total += c.localName === 'defs' ? 0 : weigh(c);
  // パーツは未使用でも bbox 計測のために一度展開されるので、単体でも上限と循環を確認する
  for (const c of svg.querySelectorAll(':scope > defs > g')) total = Math.max(total, weigh(c));
  if (total > LIMITS.rendered) throw new Error(`Drawing expands to ${total} rendered elements (limit ${LIMITS.rendered}). Reduce nested <use> repetition.`);
}

function render() {
  const { width: w, height: h } = state;
  const svg = parseSvg(buildSvg());
  checkBudget(svg);
  const wrap = $('#canvas');
  wrap.style.width = `min(100%, calc((100vh - 96px) * ${w / h}))`;
  // 作品は shadow root の中に置き、id がページ本体の UI と衝突しないようにする
  svg.style.display = 'block';
  svg.style.width = '100%';
  svg.style.height = 'auto';
  (wrap.shadowRoot || wrap.attachShadow({ mode: 'open' })).replaceChildren(svg);
  lastDiag = diagnose(svg);
  if (showGrid) svg.appendChild(parseSvg(`<svg xmlns="${NS}">${gridMarkup(w, h)}</svg>`).firstElementChild);
  renderPanel();
  let saveError = '';
  // 閲覧専用のときは保存しない（保存済みの自分の作品を上書きしないため）
  if (!viewOnly) try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { saveError = e.name; console.warn('autosave failed:', e); }
  $('#save-warn').hidden = !saveError;
  return lastDiag;
}

async function rasterize(svgStr, scale = 1) {
  const url = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('SVG rasterization failed.')); img.src = url; });
    const c = document.createElement('canvas');
    scale = Math.min(scale, 4096 / Math.max(state.width, state.height));
    c.width = Math.round(state.width * scale);
    c.height = Math.round(state.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

// ---------------------------------------------------------------- tools

const SVG_ARG = 'SVG markup fragment (one or more elements, well-formed XML, no outer <svg>). Absolute coordinates in canvas units.';

const TOOLS = [
  {
    name: 'gg_about',
    description: 'READ THIS FIRST. Returns the drawing guide (workflow, rules, allowed SVG subset) for this canvas.',
    readOnly: true,
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const res = await fetch('skill.md');
      if (!res.ok) throw new Error(`The guide (skill.md) could not be loaded: HTTP ${res.status}.`);
      return { guide: await res.text() };
    },
  },
  {
    name: 'gg_new_canvas',
    description: 'Start a new drawing. Erases all layers and parts. Origin is top-left, x right, y down.',
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'number', description: 'Canvas width in units (default 800).' },
        height: { type: 'number', description: 'Canvas height in units (default 600).' },
        background: { type: 'string', description: 'CSS color of the background (default #ffffff).' },
        title: { type: 'string', description: 'Title of the work.' },
      },
    },
    run: ({ width = 800, height = 600, background = '#ffffff', title = 'untitled' }) => {
      checkCanvas({ width, height, background });
      state = fresh({ width, height, background, title: String(title).slice(0, 120) });
    },
  },
  {
    name: 'gg_define_part',
    description: 'Define (or redefine) a reusable named part. Draw it centred on the origin (0,0) so it can be placed with <use href="#name" transform="translate(x y) rotate(a) scale(s)"/> inside any layer or other part. Redefining updates every place it is used.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique id of the part, e.g. "tree", "eye".' },
        svg: { type: 'string', description: SVG_ARG + ' Centre the part on 0,0.' },
      },
      required: ['name', 'svg'],
    },
    run: ({ name, svg }) => {
      checkId(name, 'Part name');
      if (state.layers.some((l) => l.id === name)) throw new Error(`"${name}" is already a layer id. Pick another name.`);
      const clean = sanitize(svg, `Part "${name}"`);
      const cur = state.parts.find((p) => p.name === name);
      if (cur) cur.svg = clean; else state.parts.push({ name, svg: clean });
    },
  },
  {
    name: 'gg_set_layer',
    description: 'Create or replace one layer of the drawing. Layers stack in creation order (later = in front). Calling again with the same id replaces its whole content and keeps its stacking position, which is how you fix things.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Layer id, e.g. "sky", "mountains", "figure".' },
        svg: { type: 'string', description: SVG_ARG },
        before: { type: 'string', description: 'Optional: id of an existing layer to place this layer directly behind. Omit to keep position (existing) or put on top (new).' },
      },
      required: ['id', 'svg'],
    },
    run: ({ id, svg, before }) => {
      checkId(id, 'Layer id');
      if (state.parts.some((p) => p.name === id)) throw new Error(`"${id}" is already a part name. Pick another id.`);
      if (before !== undefined && (before === id || !state.layers.some((l) => l.id === before))) {
        throw new Error(`before: no other layer with id "${before}". Existing layers (back to front): ${state.layers.map((l) => l.id).join(', ') || '(none)'}.`);
      }
      const clean = sanitize(svg, `Layer "${id}"`);
      let i = state.layers.findIndex((l) => l.id === id);
      if (i >= 0 && before === undefined) { state.layers[i].svg = clean; return; }
      if (i >= 0) state.layers.splice(i, 1);
      const layer = { id, svg: clean };
      if (before === undefined) state.layers.push(layer);
      else state.layers.splice(state.layers.findIndex((l) => l.id === before), 0, layer);
    },
  },
  {
    name: 'gg_remove',
    description: 'Remove a layer or a part by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Layer id or part name.' } }, required: ['id'] },
    run: ({ id }) => {
      const n = state.layers.length + state.parts.length;
      state.layers = state.layers.filter((l) => l.id !== id);
      state.parts = state.parts.filter((p) => p.name !== id);
      if (state.layers.length + state.parts.length === n) throw new Error(`No layer or part with id "${id}".`);
    },
  },
  {
    name: 'gg_get_scene',
    description: 'Inspect the current drawing: canvas size, layers (back to front) and parts with measured bounding boxes [x, y, width, height], plus warnings. Set include_svg to also get the full SVG source. Set include_json to also get the project data: save that object as a .json file to keep the drawing when no human is there to download it.',
    readOnly: true,
    untrusted: true, // 返す SVG には他者（読み込んだ JSON など）が書いた文字列が含まれうる
    inputSchema: {
      type: 'object',
      properties: {
        include_svg: { type: 'boolean', description: 'Also return the complete SVG document.' },
        include_json: { type: 'boolean', description: 'Also return the project data as `json`, the same content as the page\'s JSON download (large; default false).' },
      },
    },
    // json は「JSON」ボタンの保存内容と同じ。呼び出し側が書き換えても state に届かないよう複製を返す
    run: ({ include_svg = false, include_json = false }) => ({
      title: state.title,
      ...lastDiag,
      ...(include_svg ? { svg: buildSvg() } : {}),
      ...(include_json ? { json: structuredClone(state) } : {}),
    }),
  },
  {
    name: 'gg_render',
    description: 'Prepare the canvas for visual review. Turns the coordinate grid overlay on or off (the grid is never exported) and returns measured bounding boxes and warnings. After calling this, LOOK at the page (take a screenshot) and compare with your intent before continuing. Set include_png to receive the image as a PNG data URL if you cannot take screenshots.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        grid: { type: 'boolean', description: 'Show labelled coordinate grid (default true).' },
        include_png: { type: 'boolean', description: 'Return a PNG data URL of the render (large; default false).' },
      },
    },
    run: async ({ grid = true, include_png = false }) => {
      showGrid = !!grid;
      $('#grid').checked = showGrid;
      render();
      const out = { ...lastDiag, grid: showGrid, next: 'Take a screenshot of the page now and check the drawing against your plan. Fix layers with gg_set_layer (same id).' };
      if (include_png) out.png_data_url = (await rasterize(buildSvg({ grid: showGrid }), Math.min(1, 800 / Math.max(state.width, state.height)))).toDataURL('image/png');
      return out;
    },
  },
  {
    name: 'gg_finish',
    description: 'Mark the drawing as finished: record title / author / notes for the exported data and hide the grid. A human then downloads SVG, PNG and JSON from the page. If no human is there (headless run), fetch the files yourself with gg_get_scene {include_svg, include_json} and save them.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Final title.' },
        author: { type: 'string', description: 'Who drew it, e.g. the model name.' },
        notes: { type: 'string', description: 'Short artist statement or the prompt that was drawn.' },
      },
    },
    run: ({ title, author, notes }) => {
      if (title !== undefined) state.title = String(title).slice(0, 120);
      if (author !== undefined) state.author = String(author).slice(0, 120);
      if (notes !== undefined) state.notes = String(notes).slice(0, 2000);
      showGrid = false;
      $('#grid').checked = false;
    },
  },
];

/** 操作ログは件数と合計文字数に上限を設け、超えたら古いものから捨てる */
function trimHistory() {
  const h = state.history;
  const sizes = h.map((e) => JSON.stringify(e).length);
  let chars = sizes.reduce((a, b) => a + b, 0);
  let drop = Math.max(0, h.length - LIMITS.historyEntries);
  for (let i = 0; i < drop; i++) chars -= sizes[i];
  while (drop < h.length - 1 && chars > LIMITS.historyChars) chars -= sizes[drop++];
  if (drop) { h.splice(0, drop); state.historyTruncated = true; }
}
function pushHistory(entry) {
  state.history.push(entry);
  trimHistory();
}

async function call(name, args = {}) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Unknown tool "${name}". Available: ${TOOLS.map((t) => t.name).join(', ')}.` };
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'Arguments must be a JSON object.' };
  if (asking && !tool.readOnly) {
    return { ok: false, error: `The page is waiting for the human to answer a dialog about opening a drawing from a URL, so ${name} is not available yet. Retry after they answer.` };
  }
  if (viewOnly && !tool.readOnly) {
    const error = `This drawing was opened from a URL and is view-only, so ${name} is not available. ` +
      `Read-only tools still work: ${TOOLS.filter((t) => t.readOnly).map((t) => t.name).join(', ')}. ` +
      'To draw, the human must open this page without the "url" parameter.';
    logLine(name, args, false, 'view-only');
    return { ok: false, error };
  }
  // 巻き戻し用のコピーは状態を書き換えるツールのときだけ取る
  const backup = tool.readOnly ? null : JSON.stringify(state);
  try {
    const res = await tool.run(args);
    if (tool.readOnly) { logLine(name, args, true); return { ok: true, ...res }; }
    pushHistory({ t: new Date().toISOString(), tool: name, args });
    const diag = render();
    logLine(name, args, true);
    return { ok: true, ...diag };
  } catch (e) {
    if (backup) state = JSON.parse(backup);
    render();
    logLine(name, args, false, e.message);
    return { ok: false, error: e.message };
  }
}

// ---------------------------------------------------------------- UI

const LOG_ARGS_CHARS = 50_000; // ログ1行を開いたときに表示する引数の上限（全文は JSON にある）

/** ログ1行。引数は開いたときに初めて DOM にする（1000 件ぶんを先に作ると重い）。読み込んだログも通るので textContent だけで組む */
function logItem(when, name, args, ok = true, msg = '') {
  const li = document.createElement('li');
  li.className = ok ? 'ok' : 'err';
  const target = String(args.id || args.name || args.title || '').slice(0, 80);
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = `${when} ${name}${target ? ` · ${target}` : ''}${ok ? '' : ` — ${msg}`}`;
  details.append(summary);
  details.addEventListener('toggle', () => {
    if (!details.open || details.childElementCount > 1) return;
    const text = JSON.stringify(args, null, 2);
    const pre = document.createElement('pre');
    pre.textContent = text.length > LOG_ARGS_CHARS ? `${text.slice(0, LOG_ARGS_CHARS)}\n…（残り ${text.length - LOG_ARGS_CHARS} 文字）` : text;
    details.append(pre);
  });
  li.append(details);
  return li;
}

function logLine(name, args, ok, msg) {
  const log = $('#log');
  log.prepend(logItem(new Date().toLocaleTimeString(), name, args, ok, msg));
  while (log.childElementCount > LIMITS.historyEntries * 2) log.lastElementChild.remove();
}

/** 作品を読み込んだとき、保存されていた操作ログをログ欄に並べ直す（新しいものが上） */
function restoreLog() {
  const when = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString(); };
  $('#log').replaceChildren(...state.history.map((e) => logItem(when(e.t), e.tool, e.args)).reverse());
  const note = $('#log-note');
  note.textContent = `保存されていた操作 ${state.history.length} 件を表示しています。` +
    (state.historyTruncated ? '上限を超えた古い操作は残っていません。' : '');
  note.hidden = state.history.length === 0;
}

function renderPanel() {
  $('#title').value = state.title;
  $('#meta').textContent = `${state.width} × ${state.height} · ${state.background}` + (state.author ? ` · by ${state.author}` : '');
  const item = (label, bbox, extra) => {
    const li = document.createElement('li');
    li.innerHTML = `<b>${esc(label)}</b><span>${bbox.join(', ')}${extra ? ` · ${esc(extra)}` : ''}</span>`;
    return li;
  };
  $('#layers').replaceChildren(...[...lastDiag.layers].reverse().map((l) => item(l.id, l.bbox, `${l.elements} el`)));
  $('#parts').replaceChildren(...lastDiag.parts.map((p) => item(p.name, p.bbox, `×${p.uses}`)));
  $('#layers-empty').hidden = lastDiag.layers.length > 0;
  $('#parts-empty').hidden = lastDiag.parts.length > 0;
  $('#warnings').replaceChildren(...lastDiag.warnings.map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  $('#warn-box').hidden = lastDiag.warnings.length === 0;
}

function download(name, blob) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = () => (state.title.trim().replace(/[\\/:*?"<>|\s]+/g, '-') || 'untitled').slice(0, 60);

const SHARE_HASHTAG = '#LLMがお絵描き';
const shareText = () => `${state.title}${state.author ? ` — drawn by ${state.author}` : ''} ${SHARE_HASHTAG}`;

async function pngBlob() {
  const c = await rasterize(buildSvg(), 2);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed.'))), 'image/png'));
}

/**
 * サーバーなしの共有。OS の共有シート → クリップボード → ダウンロードの順に試す。
 * 画像はユーザーの端末から直接渡すだけで、どこにもアップロードしない。
 */
async function share() {
  const status = $('#share-status');
  const say = (msg, withPostLink) => {
    status.replaceChildren(msg);
    if (withPostLink) {
      const a = Object.assign(document.createElement('a'), { href: `https://x.com/intent/post?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener noreferrer', textContent: 'X の投稿画面を開く' });
      status.append(' ', a);
    }
  };
  const text = shareText();
  const name = `${slug()}.png`;
  const blobPromise = pngBlob();

  // クリップボードはクリック直後（await の前）に呼ばないと拒否されるブラウザがあるので、先に Promise のまま渡せる形を用意
  const copy = () => navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
  try {
    const probe = new File([new Blob([], { type: 'image/png' })], name, { type: 'image/png' });
    if (navigator.canShare?.({ files: [probe] })) {
      const file = new File([await blobPromise], name, { type: 'image/png' });
      try {
        await navigator.share({ files: [file], title: state.title, text });
        return say('共有シートに渡しました。');
      } catch (e) {
        if (e.name === 'AbortError') return say('共有をキャンセルしました。');
        console.warn('navigator.share failed, falling back:', e);
      }
    }
    if (navigator.clipboard?.write && window.ClipboardItem) {
      try {
        await copy();
        return say('画像をコピーしました。投稿欄に貼り付けてください。', true);
      } catch (e) { console.warn('clipboard write failed, falling back:', e); }
    }
    download(name, await blobPromise);
    say('この環境では直接共有できないため、PNG を保存しました。投稿に添付してください。', true);
  } catch (e) {
    say(`共有に失敗しました: ${e.message}`);
  }
}

/**
 * X への共有。投稿画面の URL には画像を付けられないので、
 * 画像をクリップボードに入れてから投稿画面を開き、貼り付けてもらう。
 */
async function shareToX() {
  const status = $('#share-status');
  const text = shareText();
  const url = `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
  const blobPromise = pngBlob();
  let how;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
    how = '画像をコピーしました。X の投稿欄で Ctrl+V（Mac は ⌘V）で貼り付けてください。';
  } catch (e) {
    console.warn('clipboard write failed, falling back to download:', e);
    try { download(`${slug()}.png`, await blobPromise); } catch (e2) { status.replaceChildren(`共有に失敗しました: ${e2.message}`); return; }
    how = '画像をコピーできなかったため PNG を保存しました。X の投稿に添付してください。';
  }
  // コピー完了後に開く（先に開くとこのタブがフォーカスを失い、コピーが拒否される）
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  status.replaceChildren(how);
  if (!win) status.append(' ', Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: 'X の投稿画面を開く' }));
}

/** 保存データ・外部ファイルは信用せず、必ずサニタイズし直して取り込む */
function loadProject(data) {
  if (!data || typeof data !== 'object' || data.format !== FORMAT) throw new Error(`format が "${FORMAT}" の JSON ではありません。`);
  // 重い処理（sanitize・描画）の前に、形・件数・合計文字数・id の重複を確かめる
  const ids = new Set();
  let chars = 0;
  for (const [key, idKey] of [['parts', 'name'], ['layers', 'id']]) {
    const list = data[key] ?? [];
    if (!Array.isArray(list)) throw new Error(`${key} が配列ではありません。`);
    if (list.length > LIMITS.items) throw new Error(`${key} が多すぎます（${list.length} 件、上限 ${LIMITS.items}）。`);
    for (const x of list) {
      if (!x || typeof x !== 'object' || typeof x.svg !== 'string') throw new Error(`${key} の要素の形が正しくありません。`);
      if (ids.has(x[idKey])) throw new Error(`id "${String(x[idKey]).slice(0, 64)}" が重複しています。`);
      ids.add(x[idKey]);
      chars += x.svg.length;
    }
  }
  if (chars > LIMITS.total) throw new Error(`マークアップの合計が大きすぎます（${chars} 文字、上限 ${LIMITS.total}）。`);
  const canvas = { width: data.width, height: data.height, background: data.background };
  checkCanvas(canvas);
  const next = fresh({ ...canvas, title: String(data.title || 'untitled').slice(0, 120) });
  next.author = String(data.author || '').slice(0, 120);
  next.notes = String(data.notes || '').slice(0, 2000);
  for (const p of data.parts || []) { checkId(p.name, 'Part name'); next.parts.push({ name: p.name, svg: sanitize(p.svg, `Part "${p.name}"`) }); }
  for (const l of data.layers || []) { checkId(l.id, 'Layer id'); next.layers.push({ id: l.id, svg: sanitize(l.svg, `Layer "${l.id}"`) }); }
  // 操作ログは描画には使わないが、書き出しに含まれるので形だけ整える
  const log = Array.isArray(data.history) ? data.history : [];
  next.history = log.slice(-LIMITS.historyEntries)
    .filter((e) => e && typeof e === 'object' && typeof e.tool === 'string' && e.args && typeof e.args === 'object' && !Array.isArray(e.args))
    .map((e) => ({ t: String(e.t ?? '').slice(0, 40), tool: e.tool.slice(0, 64), args: e.args }));
  next.historyTruncated = !!data.historyTruncated || next.history.length < log.length;
  const prev = state;
  state = next;
  trimHistory();
  try { render(); } catch (e) { state = prev; render(); throw e; }
  restoreLog();
}

/** 上限つきで本文を読む。Content-Length は信用できないので、受け取りながら数える（展開後のバイト数） */
async function fetchText(url, maxBytes) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (new URL(res.url).origin !== location.origin) throw new Error('別のサイトへ転送されました。');
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { reader.cancel(); throw new Error(`ファイルが大きすぎます（上限 ${maxBytes / 1e6} MB）。`); }
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(await new Blob(chunks).arrayBuffer());
  } catch (e) {
    throw e.name === 'AbortError' ? new Error('読み込みがタイムアウトしました。') : e;
  } finally { clearTimeout(timer); }
}

/**
 * ?url= の JSON を閲覧専用で開く。同じオリジンの URL だけ（CSP の connect-src 'self' とも一致）。
 * 開いたら true、ユーザーが断ったら false。失敗は例外で、その場合は閲覧専用にならない。
 */
async function openRemote(raw) {
  let url;
  try { url = new URL(raw, location.href); } catch { throw new Error('url パラメータを URL として解釈できません。'); }
  if (url.origin !== location.origin) throw new Error(`このサイト（${location.origin}）に置かれた JSON だけ開けます。`);
  const shown = url.href.length > 300 ? `${url.href.slice(0, 300)}…` : url.href;
  // confirm() は使わない。裏のタブや事前レンダリング中だと、Chrome はダイアログを出さずに false を返す
  if (!await askOpen(shown)) return false;
  // 読み込み中に書き込み系ツールが呼ばれても保存済みの作品を上書きしないよう、先に閲覧専用にする
  viewOnly = url.href;
  try {
    loadProject(JSON.parse(await fetchText(url, LIMITS.fileBytes)));
  } catch (e) { viewOnly = ''; throw e; }
  return true;
}

/** ページ内のダイアログで確認する。答えを待つ間は、空の状態で保存済みの作品を上書きしないよう書き込みを止める */
function askOpen(shown) {
  const dlg = $('#ask-open');
  $('#ask-open-url').textContent = shown;
  dlg.returnValue = '';
  asking = true;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => { asking = false; resolve(dlg.returnValue === 'ok'); }, { once: true });
    dlg.showModal();
  });
}

function showViewOnly() {
  for (const s of ['#title', '#open', '#clear', '#run', '#manual']) $(s).disabled = true;
  $('#open').parentElement.classList.add('disabled');
  const back = Object.assign(document.createElement('a'), { href: location.pathname, textContent: '自分のキャンバス' });
  const note = $('#view-note');
  note.replaceChildren(`閲覧専用: ${decodeURI(new URL(viewOnly).pathname)} を表示中です。ブラウザには保存されず、続きは描けません。続きを描くには JSON を保存してから、`, back, ' の「開く」で読み込んでください。');
  note.hidden = false;
}

/** 手動入力: ツール呼び出し JSON（単体 or 配列）か、SVG 文書そのもの */
async function runManual(text) {
  text = text.trim().replace(/^```\w*\s*|\s*```$/g, '');
  if (!text) return '入力が空です。';
  if (text.startsWith('<')) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.localName !== 'svg') return 'SVG として解釈できませんでした。';
    const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const width = vb.length === 4 ? vb[2] : parseFloat(root.getAttribute('width')) || 800;
    const height = vb.length === 4 ? vb[3] : parseFloat(root.getAttribute('height')) || 600;
    let r = await call('gg_new_canvas', { width, height, title: root.querySelector(':scope > title')?.textContent || 'imported' });
    if (r.ok) r = await call('gg_set_layer', { id: 'main', svg: root.innerHTML });
    return r.ok ? 'SVG を 1 レイヤー "main" として取り込みました。' : r.error;
  }
  let calls;
  try { calls = JSON.parse(text); } catch (e) { return `JSON として解釈できませんでした: ${e.message}`; }
  if (!Array.isArray(calls)) calls = [calls];
  let done = 0;
  for (const c of calls) {
    const r = await call(c.tool || c.name, c.args || c.arguments || c.input || {});
    if (!r.ok) return `${done} 件成功後にエラー: ${r.error}`;
    done++;
  }
  return `${done} 件のツール呼び出しを実行しました。`;
}

function bindUi() {
  $('#title').addEventListener('change', (e) => { if (viewOnly) return; state.title = e.target.value.slice(0, 120) || 'untitled'; render(); });
  $('#grid').addEventListener('change', (e) => { showGrid = e.target.checked; render(); });
  $('#dl-svg').addEventListener('click', () => download(`${slug()}.svg`, new Blob([buildSvg()], { type: 'image/svg+xml' })));
  $('#dl-png').addEventListener('click', async () => download(`${slug()}.png`, await pngBlob()));
  $('#share').addEventListener('click', share);
  $('#share-x').addEventListener('click', shareToX);
  $('#dl-json').addEventListener('click', () => download(`${slug()}.json`, new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' })));
  $('#open').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || viewOnly) return;
    try {
      if (f.size > LIMITS.fileBytes) throw new Error(`ファイルが大きすぎます（上限 ${LIMITS.fileBytes / 1e6} MB）。`);
      loadProject(JSON.parse(await f.text())); $('#manual-status').textContent = `${f.name} を読み込みました。`;
    } catch (err) { $('#manual-status').textContent = `読み込み失敗: ${err.message}`; }
  });
  $('#clear').addEventListener('click', async () => {
    if (state.layers.length + state.parts.length > 0 && !confirm('現在の絵を消去して新規キャンバスにしますか？')) return;
    const r = await call('gg_new_canvas', {});
    if (!r.ok) return;
    // history は fresh() で空になっているので、ログ欄も今の gg_new_canvas の1行だけにそろえる
    const log = $('#log');
    log.replaceChildren(...[log.firstElementChild].filter(Boolean));
    $('#log-note').hidden = true;
  });
  $('#run').addEventListener('click', async () => { $('#manual-status').textContent = await runManual($('#manual').value); });
}

// ---------------------------------------------------------------- transports

async function registerWebMcp() {
  const badge = $('#webmcp');
  const mc = document.modelContext || navigator.modelContext;
  if (!mc || typeof mc.registerTool !== 'function') {
    badge.textContent = 'WebMCP: 非対応（window.gg / 手動入力で利用可）';
    badge.className = 'badge off';
    return;
  }
  let n = 0;
  for (const t of TOOLS) {
    try {
      await mc.registerTool({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { readOnlyHint: !!t.readOnly, untrustedContentHint: !!t.untrusted },
        execute: async (args) => JSON.stringify(await call(t.name, args || {})),
      });
      n++;
    } catch (e) { console.warn('WebMCP registerTool failed:', t.name, e); }
  }
  badge.textContent = `WebMCP: ${n} tools 登録済み`;
  badge.className = n ? 'badge on' : 'badge off';
}

window.gg = {
  call,
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  svg: () => buildSvg(),
  get state() { return structuredClone(state); },
};

async function boot() {
  const raw = new URLSearchParams(location.search).get('url');
  if (raw) {
    try {
      if (await openRemote(raw)) { showViewOnly(); return; }
    } catch (e) {
      console.warn('remote open failed:', e);
      const note = $('#view-note');
      note.textContent = `url で指定された作品を開けませんでした: ${e.message}`;
      note.classList.add('err');
      note.hidden = false;
    }
  }
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved) loadProject(JSON.parse(saved)); else render();
  } catch (e) { console.warn('saved state discarded:', e); state = fresh(); render(); }
}

bindUi();
boot().finally(registerWebMcp);
