import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const defaultSourceProject = fileURLToPath(new URL('../../SUMO 3D', import.meta.url));
const sourceProject = process.argv[2] ? path.resolve(process.argv[2]) : defaultSourceProject;
const sourceRoot = path.join(sourceProject, 'src');
const targetRoot = path.join(projectRoot, 'src', 'sumo3d');

const files = [
  'network.ts',
  'diorama/stage.ts',
  'diorama/park.ts',
  'diorama/paint.ts',
  'diorama/terrain.ts',
  'diorama/cars.ts',
  'replay/sample.ts',
  'replay/lamps.ts',
  'replay/data.ts',
  'classic/intersection/frame.ts',
];

function adaptImports(code, relativePath) {
  code = code
    .replace(/(['"])\.\.\/classic\/scene\//g, '$1../../scene/')
    .replace(/(['"])\.\.\/classic\/intersection\/actors(?=['"])/g, '$1../../intersection/actors')
    .replace(/(['"])\.\.\/classic\/survey\//g, '$1../../survey/');

  if (relativePath === 'classic/intersection/frame.ts') {
    code = code.replace(/(['"])\.\.\/survey\/types\.ts(?=['"])/g, '$1../../../survey/types.ts');
  }

  return code;
}

const copies = files.map((relativePath) => {
  const sourcePath = path.join(sourceRoot, relativePath);
  const code = readFileSync(sourcePath, 'utf8');
  return { relativePath, code: adaptImports(code, relativePath) };
});

for (const { relativePath, code } of copies) {
  const targetPath = path.join(targetRoot, relativePath);
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, code, 'utf8');
}

console.log(`Synced ${copies.length} files from ${sourceRoot} to ${targetRoot}`);
