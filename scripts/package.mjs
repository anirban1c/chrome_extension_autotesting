// Stamps a version into manifest.json, package.json and package-lock.json, then zips the shipped files.
// Usage: node scripts/package.mjs <version> [out-dir]   (pass --stamp-only to skip the zip)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHIPPED = ['manifest.json', 'background.js', 'content', 'lib', 'offscreen', 'sidepanel'];

export function stamp(json, version) {
  const out = { ...json, version };
  if (out.packages?.['']) out.packages = { ...out.packages, '': { ...out.packages[''], version } };
  return out;
}

function stampFile(file, version) {
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, JSON.stringify(stamp(JSON.parse(text), version), null, 2) + (text.endsWith('\n') ? '\n' : ''));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const stampOnly = args.includes('--stamp-only');
  const [version, outDir = 'dist'] = args.filter((a) => a !== '--stamp-only');
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) { console.error('Usage: node scripts/package.mjs <x.y.z> [out-dir]'); process.exit(2); }
  for (const f of ['manifest.json', 'package.json', 'package-lock.json']) stampFile(f, version);
  if (JSON.parse(readFileSync('manifest.json', 'utf8')).version !== version) throw new Error('manifest.json version mismatch');
  if (!stampOnly) {
    mkdirSync(outDir, { recursive: true });
    const zip = resolve(outDir, `site-autotester-v${version}.zip`);
    execFileSync('zip', ['-r', '-X', '-q', zip, ...SHIPPED, '-x', '*.DS_Store'], { stdio: 'inherit' });
    console.log(join(outDir, `site-autotester-v${version}.zip`));
  }
}
