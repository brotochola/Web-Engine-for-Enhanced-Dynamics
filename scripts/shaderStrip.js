/**
 * E-560: the production bundles carry the engine's GLSL and WGSL without their comments, indentation, trailing spaces and
 * blank lines: the shader files of src/shaders (the bundle's EngineShaders) and the shader text the engine writes in JS
 * (the string and template literals of the minified workers). They were a sixth of the bundle's inflated payload.
 *
 * The renderer edits shader text when it loads it: replaceOnce, hasOnce, requireMarks, replace, indexOf and includes
 * (src/render/shaderEdit.js and the modules that build variants) look for exact text, often with its indentation
 * ('  @location(1) aInstXY: vec2<f32>,\n') or a comment ('  // weed:afterAnchor\n'). Every string the workers' code
 * holds (a literal, or a piece of a template) may be such a needle, and stripping can change what one finds only where
 * the needle holds a space, a line end or a comment's mark: a word or a piece of code without them is found where it was.
 * So for each needle that holds one:
 * - where it occurs over bytes stripping would remove, those bytes stay (a comment it touches stays whole); an
 *   occurrence inside a comment (or a line comment and its line end) is prose, not the code's, unless the needle holds
 *   a comment's mark;
 * - it occurs as often in the stripped text as in the code of the text it was in: where stripping would make it occur
 *   anew, the bytes of that occurrence stay;
 * - where it crosses a place the run-time code joins text (a template's ${…}, a text's start and end, a file's
 *   `// #include` line), the part inside this text keeps its bytes.
 * Also:
 * - a shader literal the code looks for inside another text (a variant's mark of several lines) is a needle: it is not
 *   stripped;
 * - the comments the engine reads stay with their line: `// #include`, `// #if`, `// #endif`, `// weed:<mark>`;
 * - a text's first line keeps its indentation and its line end, its last line without a line end is kept whole: code
 *   joins other text there, mid-line;
 * - a text the tokenizer cannot read with certainty (a nested or unclosed block comment, a line continuation, a CR, a
 *   comment's end outside one, a preprocessor line whose block comment goes on to the next line) is left as it is, and
 *   so is one that is not a shader's (a quote, JS).
 *
 * Only the production bundles strip: the debug bundle keeps the sources as written, so a shader's compile error and a
 * program read in a GPU debugger say what the files say.
 */
import { parseSync } from '@babel/core';

/** A template's ${…} while its text is stripped (no engine string holds it). */
export const HOLE = '\u0000';

/** A comment the engine reads: `// #include`, `// #if NAME`, `// #endif NAME`, `// weed:<mark>`. */
const DIRECTIVE = /^\/\/ ?(#|weed:)/;

/** Text that is shader code: GLSL or WGSL. A literal is stripped only if it has a line end and one of these. */
const SHADER_MARKS = /@(fragment|vertex|compute|location\(|builtin\(|group\(|binding\()|#version|precision (high|medium|low)p|gl_(Position|FragCoord|FragColor|InstanceID|VertexID|FragDepth)|\bvoid main\(|\buniform \w+ \w+|\b(in|out) (vec[234]|float|int|uint|mat[234]) \w|\bvec[234]<f32>|\bfn \w+\(|var<(uniform|storage|private|workgroup)|textureSample\w*\(|texelFetch\(|\btexture\(/;
/**
 * Code that is not a shader's (JS, a URL in a string): a literal with it outside its comments is left alone. GLSL and
 * WGSL have no strings, so a quote is not theirs. WGSL's ptr<function, T> is.
 */
const NOT_SHADER = /["'`]|===|!==|=>|\bfunction\s*[\w$]*\s*\(|\bconsole\.|\bimport\b|\brequire\(|\bthis\.|\bwindow\b|\bdocument\b/;

/** Whether `text` (a literal's value, a template's pieces joined) reads as GLSL or WGSL. */
export function isShaderText(text) {
  return text.length > 24 && text.indexOf('\n') >= 0 && SHADER_MARKS.test(text);
}

/** Whether stripping can change where a needle is found: it holds a space, a line end or a comment's mark. */
function needleMatters(s) {
  return /\s/.test(s) && /\S/.test(s) || s.indexOf('//') >= 0 || s.indexOf('/*') >= 0 || s.indexOf('*/') >= 0;
}

/** Whether a needle is meant for comment text too: it holds a comment's mark. */
function seesComments(s) {
  return s.indexOf('//') >= 0 || s.indexOf('/*') >= 0 || s.indexOf('*/') >= 0;
}

/**
 * The needles that matter (needleMatters) among the engine's strings.
 * @param {Iterable<string>} strings
 * @returns {string[]}
 */
export function needleSet(strings) {
  const out = new Set();
  for (const s of strings) {
    if (typeof s !== 'string' || s.length < 2 || s.indexOf(HOLE) >= 0 || !needleMatters(s)) continue;
    out.add(s);
  }
  return [...out];
}

/**
 * The comments and lines of `text`; null when the text cannot be read for certain.
 * @param {string} text
 */
function lex(text) {
  const n = text.length;
  /** Each byte's comment (an index into comments), or -1. */
  const commentOf = new Int32Array(n).fill(-1);
  /** [start, end, block] of each comment: a line comment ends before its line end. */
  const comments = [];
  const lineStarts = [0];
  let code = '';
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) return null; // a CR: the bundle's sources are LF
    if (c === 10) {
      lineStarts.push(i + 1);
      code += '\n';
      continue;
    }
    if (c === 47 /* / */ && text.charCodeAt(i + 1) === 47) {
      let end = text.indexOf('\n', i);
      if (end < 0) end = n;
      if (text.charCodeAt(end - 1) === 92 /* \ */) return null; // continued onto the next line
      for (let j = i; j < end; j++) commentOf[j] = comments.length;
      comments.push([i, end, false]);
      i = end - 1;
      continue;
    }
    if (c === 47 && text.charCodeAt(i + 1) === 42 /* * */) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return null; // unclosed
      // WGSL nests block comments and GLSL does not: one inside another could be read either way.
      if (text.slice(i + 2, close).indexOf('/*') >= 0) return null;
      const end = close + 2;
      // A preprocessor line goes on past a comment's line ends (the comment is one space): its lines would part.
      if (/^[ \t]*#/.test(text.slice(lineStarts[lineStarts.length - 1], i)) && text.slice(i, end).indexOf('\n') >= 0) return null;
      for (let j = i; j < end; j++) {
        commentOf[j] = comments.length;
        if (text.charCodeAt(j) === 10) lineStarts.push(j + 1);
      }
      comments.push([i, end, true]);
      i = end - 1;
      code += ' ';
      continue;
    }
    if (c === 42 && text.charCodeAt(i + 1) === 47) return null; // a comment's end outside one: it starts in a comment
    if (c === 92 && (i + 1 === n || text.charCodeAt(i + 1) === 10)) return null; // a line continuation
    code += text[i];
  }
  return { commentOf, comments, lineStarts, code };
}

/** The index of the line holding byte `at`. */
function lineOf(lineStarts, at) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const isSpace = (c) => c === 32 || c === 9;
const WORD = /\w/;

/**
 * `text` stripped but for its pinned bytes.
 * @returns {{ out: string, removed: Uint8Array, outToRaw: Int32Array }} removed: 1 for each byte of `text` the output
 *   does not carry; outToRaw: the byte of `text` each output character comes from
 */
function render(text, lexed, pin) {
  const { commentOf, comments, lineStarts } = lexed;
  const n = text.length;
  const removed = new Uint8Array(n);
  const outChars = [];
  const outToRaw = [];
  const lines = lineStarts.length;
  for (let l = 0; l < lines; l++) {
    const start = lineStarts[l];
    const nlAt = l + 1 < lines ? lineStarts[l + 1] - 1 : -1;
    const end = nlAt >= 0 ? nlAt : n;
    // The line's bytes without its unpinned comments; a block comment inside the line leaves one space.
    const at = [];
    for (let i = start; i < end; i++) {
      const c = commentOf[i];
      if (c >= 0 && !pin[i]) {
        removed[i] = 1;
        if (comments[c][2] && comments[c][0] === i) at.push(-1 - i); // the block comment's space
        continue;
      }
      at.push(i);
    }
    // Unpinned spaces before the line's first character and after its last go; the first line's stay (and the space a
    // block comment leaves there): text the code puts before it on its line stays apart from it.
    const blank = (k) => k < 0 || isSpace(text.charCodeAt(k));
    let first = 0;
    if (l > 0) while (first < at.length && blank(at[first])) first++;
    let last = at.length - 1;
    while (last >= first && blank(at[last])) last--;
    const kept = [];
    for (let k = 0; k < at.length; k++) {
      const i = at[k];
      if ((k < first || k > last) && (i < 0 || !pin[i])) {
        if (i >= 0) removed[i] = 1;
        continue;
      }
      kept.push(i);
    }
    if (nlAt >= 0 && kept.length === 0 && !pin[nlAt]) {
      removed[nlAt] = 1; // a line left empty goes with its line end
      continue;
    }
    for (const i of kept) {
      outChars.push(i < 0 ? ' ' : text[i]);
      outToRaw.push(i < 0 ? -1 - i : i);
    }
    if (nlAt >= 0) {
      outChars.push('\n');
      outToRaw.push(nlAt);
    }
  }
  return { out: outChars.join(''), removed, outToRaw: Int32Array.from(outToRaw) };
}

const edgePartsOf = new WeakMap();

/**
 * The tails and the heads of `needles`, each once, under the character that meets the edge: a tail's first, a head's last.
 * A part with no letter or digit (a line end, an indent, a comment's mark) is anywhere and says nothing of its needle.
 * @param {string[]} needles one array for every text of a bundle: its parts are made once
 * @returns {{ tails: Map<number, string[]>, heads: Map<number, string[]> }}
 */
function edgeParts(needles) {
  let parts = edgePartsOf.get(needles);
  if (parts) return parts;
  const tails = new Set();
  const heads = new Set();
  for (const needle of needles) {
    for (let k = 1; k < needle.length; k++) {
      tails.add(needle.slice(k));
      heads.add(needle.slice(0, k));
    }
  }
  const byCharacter = (strings, at) => {
    const map = new Map();
    for (const part of strings) {
      if (!WORD.test(part)) continue;
      const c = part.charCodeAt(at < 0 ? part.length - 1 : at);
      const list = map.get(c);
      if (list) list.push(part);
      else map.set(c, [part]);
    }
    return map;
  };
  parts = { tails: byCharacter(tails, 0), heads: byCharacter(heads, -1) };
  edgePartsOf.set(needles, parts);
  return parts;
}

/** Occurrences of `needle` in `text`, without overlap, as indexOf counts them (hasOnce, replaceOnce). */
function occurrences(text, needle) {
  const at = [];
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) at.push(i);
  return at;
}

/**
 * One shader text stripped of its comments, indentation, trailing spaces and blank lines, but for the bytes the engine's
 * needles need (see the file's comment).
 * @param {string} text LF; a template's ${…} as HOLE
 * @param {{ needles?: string[], joins?: number[] }} [opts] needles: needleSet's; joins: more byte offsets where
 *   run-time text is joined to this one (its start, its end and its holes are)
 * @returns {{ text: string, pinned: number } | null} null: the text is left as it is
 */
export function stripShaderText(text, { needles = [], joins = [] } = {}) {
  const lexed = lex(text);
  if (lexed === null || NOT_SHADER.test(lexed.code)) return null;
  const { commentOf, comments, lineStarts } = lexed;
  const n = text.length;
  const pin = new Uint8Array(n);
  let pinned = 0;
  const pinRange = (a, b) => {
    for (let i = a; i < b; i++) {
      if (pin[i]) continue;
      pin[i] = 1;
      pinned++;
      const c = commentOf[i];
      if (c >= 0) pinRange(comments[c][0], comments[c][1]); // a comment stays whole
    }
  };
  const lineEnd = (l) => (l + 1 < lineStarts.length ? lineStarts[l + 1] : n);
  // The comments the engine reads, with their line.
  for (const [a, b, block] of comments) {
    if (!block && DIRECTIVE.test(text.slice(a, b))) {
      const l = lineOf(lineStarts, a);
      pinRange(lineStarts[l], lineEnd(l));
    }
  }
  // A comment holding a template's ${…}: the expression's text stays inside it.
  for (let i = text.indexOf(HOLE); i >= 0; i = text.indexOf(HOLE, i + 1)) if (commentOf[i] >= 0) pinRange(i, i + 1);
  // The first line's indentation and line end; the last line whole when it has no line end.
  for (let i = 0; i < n && isSpace(text.charCodeAt(i)); i++) pinRange(i, i + 1);
  if (lineStarts.length > 1) pinRange(lineStarts[1] - 1, lineStarts[1]);
  const lastStart = lineStarts[lineStarts.length - 1];
  if (lastStart < n) pinRange(lastStart, n);

  const edges = [0, n, ...joins];
  for (let i = text.indexOf(HOLE); i >= 0; i = text.indexOf(HOLE, i + 1)) edges.push(i, i + 1);
  // Each needle's occurrences in the text's code (and in its comments if it is meant for them).
  const found = [];
  for (const needle of needles) {
    const comment = seesComments(needle);
    const at = occurrences(text, needle).filter((a) => {
      if (comment) return true;
      // Inside one comment, or one line comment and its line end: prose, not the code's.
      const c = commentOf[a];
      if (c < 0) return true;
      const [, end, block] = comments[c];
      const b = a + needle.length;
      return !(b <= end || (!block && b === end + 1 && text.charCodeAt(end) === 10));
    });
    found.push([needle, at]);
  }
  // Where a needle crosses an edge: its tail starts there (its head is in text before it), or its head ends there.
  const crossing = [];
  const { tails, heads } = edgeParts(needles);
  for (const p of edges) {
    for (const tail of tails.get(text.charCodeAt(p)) ?? []) if (text.startsWith(tail, p)) crossing.push([p, p + tail.length]);
    for (const head of heads.get(text.charCodeAt(p - 1)) ?? []) if (text.endsWith(head, p)) crossing.push([p - head.length, p]);
  }

  let r = render(text, lexed, pin);
  for (let pass = 0; ; pass++) {
    if (pass === 16) return null;
    const before = pinned;
    const sum = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + r.removed[i];
    const touched = (a, b) => sum[b] - sum[a] > 0;
    for (const [needle, at] of found) {
      for (const a of at) if (touched(a, a + needle.length)) pinRange(a, a + needle.length);
    }
    for (const [a, b] of crossing) if (touched(a, b)) pinRange(a, b);
    if (pinned !== before) r = render(text, lexed, pin);
    // A needle found more often than in the text: the bytes under each occurrence stay as they were.
    const beforeCount = pinned;
    for (const [needle, at] of found) {
      const now = occurrences(r.out, needle);
      if (now.length === at.length) continue;
      for (const o of now) pinRange(r.outToRaw[o], r.outToRaw[o + needle.length - 1] + 1);
    }
    if (pinned !== beforeCount) r = render(text, lexed, pin);
    if (pinned === before) break;
  }
  return { text: r.out, pinned };
}

/** A Babel tree, walked in source order (its comments aside). */
function walk(node, fn, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const x of v) if (x && typeof x.type === 'string') walk(x, fn, node);
    } else if (v && typeof v.type === 'string') walk(v, fn, node);
  }
}

/**
 * A script's shader literals, and its other strings (every other string literal and template piece: the needles). A
 * shader literal's own pieces are its `pieces`: they are needles only if the literal is not stripped.
 * @param {string} code
 * @param {'script' | 'module'} sourceType
 */
export function literalsOf(code, sourceType = 'script') {
  const ast = parseSync(code, { configFile: false, babelrc: false, sourceType, parserOpts: { errorRecovery: false } });
  const strings = [];
  const shaders = [];
  walk(ast, (node, parent) => {
    if (node.type === 'StringLiteral') {
      if (isShaderText(node.value) && node.value.indexOf(HOLE) < 0) {
        shaders.push({ kind: 'string', node, text: node.value, pieces: [node.value] });
      } else strings.push(node.value);
    } else if (node.type === 'TemplateLiteral') {
      const cooked = node.quasis.map((q) => q.value.cooked);
      const pieces = cooked.filter((c) => typeof c === 'string');
      // A tagged template (String.raw`…`) reads its raw text: left alone.
      const tagged = parent && parent.type === 'TaggedTemplateExpression';
      if (!tagged && pieces.length === cooked.length && !pieces.some((c) => c.indexOf(HOLE) >= 0) &&
        isShaderText(cooked.join(' '))) {
        shaders.push({ kind: 'template', node, text: cooked.join(HOLE), pieces });
      } else for (const c of pieces) strings.push(c);
    }
  });
  return { strings, shaders };
}

/** Whether stripShaderText can read `text` at all (it returns null for the rest). */
function readable(text) {
  const lexed = lex(text);
  return lexed !== null && !NOT_SHADER.test(lexed.code);
}

/** A template piece's source text for its value. */
function templateRaw(cooked) {
  return cooked.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r');
}

/**
 * The production bundle's shaders stripped (E-560): the workers' scripts with their shader literals stripped, and the
 * engine shader files.
 * @param {{ scripts: Record<string, string>, files: Record<string, string>, sourceType?: 'script' | 'module' }} input
 *   scripts by name (the workers and their common chunk), files by the path the renderer fetches them from
 * @returns {{ scripts: Record<string, string>, files: Record<string, string>, stats: object }}
 */
export function stripBundleShaders({ scripts, files, sourceType = 'script' }) {
  const parsed = {};
  const strings = [];
  for (const [name, code] of Object.entries(scripts)) {
    parsed[name] = literalsOf(code, sourceType);
    for (const s of parsed[name].strings) strings.push(s);
  }
  const haystacks = [];
  for (const [path, text] of Object.entries(files)) {
    haystacks.push({ kind: 'file', path, text: text.indexOf('\r') < 0 ? text : text.replace(/\r\n?/g, '\n') });
  }
  for (const [name, { shaders }] of Object.entries(parsed)) for (const s of shaders) haystacks.push({ ...s, script: name });

  // A shader literal the code looks for in another text is a needle, left as it is: a piece of it of six characters or
  // more (spaces aside) occurs in another shader text. So is one the tokenizer cannot read. Their pieces are needles.
  for (const h of haystacks) {
    if (h.kind === 'file') continue;
    const pieces = h.pieces.filter((q) => q.replace(/\s/g, '').length >= 6);
    h.needle = pieces.some((q) => haystacks.some((o) => o !== h && o.text !== h.text && o.text.indexOf(q) >= 0));
    if (h.needle || !readable(h.text)) for (const q of h.pieces) strings.push(q);
  }
  const needles = needleSet(strings);

  const stats = { files: 0, fileBytes: 0, fileStripped: 0, literals: 0, literalBytes: 0, literalStripped: 0, needles: needles.length, pinned: 0, leftAlone: [] };
  for (const h of haystacks) {
    const label = h.kind === 'file' ? h.path : `${h.script} ${JSON.stringify(h.text.slice(0, 50))}`;
    if (h.needle) {
      stats.leftAlone.push(`${label}: a needle`);
      continue;
    }
    const joins = [];
    // A file's include lines are where a chunk goes in (shaderChunks.js).
    if (h.kind === 'file') for (const m of h.text.matchAll(/^\/\/ #include [^\n]*$/gm)) joins.push(m.index, m.index + m[0].length);
    const r = stripShaderText(h.text, { needles, joins });
    if (r === null) {
      stats.leftAlone.push(`${label}: not read for certain`);
      continue;
    }
    h.stripped = r.text;
    stats.pinned += r.pinned;
    if (h.kind === 'file') {
      stats.files++;
      stats.fileBytes += h.text.length;
      stats.fileStripped += r.text.length;
    } else {
      stats.literals++;
      stats.literalBytes += h.text.length;
      stats.literalStripped += r.text.length;
    }
  }

  const outFiles = {};
  for (const h of haystacks) if (h.kind === 'file') outFiles[h.path] = h.stripped !== undefined ? h.stripped : h.text;
  const outScripts = {};
  for (const [name, code] of Object.entries(scripts)) {
    const edits = [];
    for (const h of haystacks) {
      if (h.script !== name || h.stripped === undefined) continue;
      if (h.kind === 'string') {
        edits.push([h.node.start, h.node.end, JSON.stringify(h.stripped)]);
        continue;
      }
      const pieces = h.stripped.split(HOLE);
      if (pieces.length !== h.node.quasis.length) throw new Error(`shaderStrip: a template of ${name} lost a \${…}`);
      h.node.quasis.forEach((q, i) => edits.push([q.start, q.end, templateRaw(pieces[i])]));
    }
    edits.sort((a, b) => b[0] - a[0]);
    const parts = [];
    let tail = code.length;
    for (const [a, b, s] of edits) {
      parts.push(code.slice(b, tail), s);
      tail = a;
    }
    parts.push(code.slice(0, tail));
    outScripts[name] = parts.reverse().join('');
  }
  return { scripts: outScripts, files: outFiles, stats };
}
