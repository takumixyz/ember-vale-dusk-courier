// Ember Vale — Dusk Courier: packaging entry point.
//
// Copies game/ and screenshots/ from this repo into the output directory,
// then builds dossier.json from the copied bytes so the dossier always
// describes exactly what was shipped. Deterministic: entries are copied in
// sorted order, file bytes are copied verbatim, and nothing time-based is
// written anywhere, so two runs produce byte-identical output.
//
// Run with Node 22+ (native TypeScript stripping); only node: imports and
// erasable type syntax are used. Works from any working directory: every
// path resolves relative to this file, except the output directory, which
// comes from MAKEFUN_OUTPUT_DIR and defaults to /output.

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 48 * 1024 * 1024,
  game_path_max_bytes: 1000,
};

type CopyStats = {
  files: number;
  bytes: number;
};

function repoRoot(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function outputDir(root: string): string {
  const fromEnv: string | undefined = process.env.MAKEFUN_OUTPUT_DIR;
  const out: string = resolve(fromEnv && fromEnv.length > 0 ? fromEnv : '/output');
  // Refuse configurations where cleaning the copied subtrees could touch
  // the source repo itself.
  if (out === root || root.startsWith(out + sep)) {
    throw new Error(`output directory ${out} would overwrite the repo at ${root}`);
  }
  return out;
}

// Recursively copy a tree in sorted order. Directory entries are sorted by
// name at every level so filesystem enumeration order can never leak into
// the result; file contents are copied byte for byte.
function copyTreeSorted(source: string, target: string, stats: CopyStats): void {
  mkdirSync(target, { recursive: true });
  const entries: string[] = readdirSync(source).sort();
  for (const name of entries) {
    const from: string = join(source, name);
    const to: string = join(target, name);
    const info = statSync(from);
    if (info.isDirectory()) {
      copyTreeSorted(from, to, stats);
    } else if (info.isFile()) {
      copyFileSync(from, to);
      stats.files += 1;
      stats.bytes += info.size;
    }
    // Symlinks and special files are skipped: the shipped game is plain
    // files only, and following links would break determinism.
  }
}

// Copy one top-level subtree (game/ or screenshots/) into the output,
// clearing any stale copy first so re-runs cannot accumulate leftovers.
// Only the two known subtrees inside the output directory are ever removed.
function copySubtree(root: string, out: string, name: string, required: boolean): CopyStats {
  const source: string = join(root, name);
  const target: string = join(out, name);
  const stats: CopyStats = { files: 0, bytes: 0 };
  if (!existsSync(source)) {
    if (required) throw new Error(`missing required directory: ${relative(root, source)}/`);
    mkdirSync(target, { recursive: true });
    return stats;
  }
  rmSync(target, { recursive: true, force: true });
  copyTreeSorted(source, target, stats);
  return stats;
}

async function main(): Promise<void> {
  const root: string = repoRoot();
  const out: string = outputDir(root);
  mkdirSync(out, { recursive: true });

  const game: CopyStats = copySubtree(root, out, 'game', true);
  const shots: CopyStats = copySubtree(root, out, 'screenshots', false);
  if (game.files === 0) throw new Error('game/ is empty; nothing to ship');

  // Build the dossier from the output directory, after copying, so it is
  // computed over the exact bytes a judge will receive.
  const dossier: Uint8Array = await buildDossier(out, CAPS);
  writeFileSync(join(out, 'dossier.json'), dossier);

  console.log(
    `ember-vale: game ${game.files} files/${game.bytes} bytes, ` +
      `screenshots ${shots.files} files/${shots.bytes} bytes, ` +
      `dossier.json ${dossier.byteLength} bytes -> ${out}`,
  );
}

main().catch((err: unknown) => {
  const message: string = err instanceof Error ? err.message : String(err);
  console.error(`ember-vale: packaging failed: ${message}`);
  process.exitCode = 1;
});
