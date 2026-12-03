import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { EVM_VERSION, SOLC_VERSION } from '../compiler.ts';
import { buildExport, type ArtifactInput } from './lib/export.ts';

const root = join(import.meta.dirname, '..');
const target = join(root, '..', 'shared', 'contracts');

function walk(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

// Only production contracts (artifacts/contracts/**), never test or build-info artifacts.
const artifacts: ArtifactInput[] = walk(join(root, 'artifacts', 'contracts'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(f, 'utf8')) as ArtifactInput);

const deploymentFiles = readdirSync(join(root, 'deployments'))
  .filter((f) => f.endsWith('.json'))
  .map((fileName) => ({
    fileName,
    data: JSON.parse(readFileSync(join(root, 'deployments', fileName), 'utf8')) as unknown,
  }));

const out = buildExport({
  solcVersion: SOLC_VERSION,
  evmVersion: EVM_VERSION,
  artifacts,
  deploymentFiles,
});

mkdirSync(join(target, 'src', 'generated'), { recursive: true });
const files: [string, string][] = [
  [join(target, 'manifest.json'), out.manifestJson],
  [join(target, 'src', 'generated', 'abis.ts'), out.abisTs],
  [join(target, 'src', 'generated', 'manifest.ts'), out.manifestTs],
];
for (const [path, content] of files) {
  writeFileSync(path, content);
  process.stdout.write(`wrote ${relative(join(root, '..'), path)}\n`);
}
