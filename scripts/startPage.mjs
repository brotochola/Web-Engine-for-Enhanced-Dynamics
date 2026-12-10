/**
 * docs/guide/START.md, the page that starts a game by copy and paste, read as its reader does: for the walk over it
 * (scripts/smokeNewGame.mjs), its node test (tests/node/startPage.test.js) and the release, which moves its engine version.
 */

/** The page, from the repository's root. */
export const START_PAGE = 'docs/guide/START.md';

/** The engine's address on the CDN: up to its version, and the version. */
export const ENGINE_ON_CDN = /(https:\/\/cdn\.jsdelivr\.net\/npm\/@weed\.js\/engine@)([^/]+)/g;

/**
 * The page's blocks: `files`, the code by the file name in the title above it (`## The page: \`index.html\``); `commands`,
 * the `sh` ones; `unnamed`, the lines of the blocks a reader would not know where to save.
 */
export function readStartPage(text) {
  const files = new Map();
  const commands = [];
  const unnamed = [];
  const lines = text.split(/\r?\n/);
  let name = null;
  for (let i = 0; i < lines.length; i++) {
    if (/^#+ /.test(lines[i])) name = /`([\w.-]+)`$/.exec(lines[i])?.[1] ?? null;
    const fence = /^```(\w*)$/.exec(lines[i]);
    if (!fence) continue;
    const end = lines.indexOf('```', i + 1);
    const code = lines.slice(i + 1, end).join('\n');
    if (fence[1] === 'sh') commands.push(code);
    else if (name && !files.has(name)) files.set(name, `${code}\n`);
    else unnamed.push(i + 1);
    i = end;
  }
  return { files, commands, unnamed };
}

/** The engine versions the text takes from the CDN, one for each address. */
export const engineVersions = (text) => [...text.matchAll(ENGINE_ON_CDN)].map((m) => m[2]);

/** The text with every CDN address at `version`. */
export const pinEngine = (text, version) => text.replace(ENGINE_ON_CDN, (_, address) => address + version);
