import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Architectural guard: the domain layer stays pure TypeScript. It may import other domain
 * modules and the packages below, nothing else (no electron, react, node:*, or other layers).
 */
const ALLOWED_PACKAGES: ReadonlySet<string> = new Set([
  // Schema validation for the project model (task 2.1). Pure JS, no platform APIs.
  'zod',
]);

const DOMAIN_DIR = dirname(fileURLToPath(import.meta.url));

const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    const isSource = /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name);
    return isSource ? [path] : [];
  });
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function findViolations(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const violations: string[] = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!specifier) continue;
    if (specifier.startsWith('.')) {
      const target = resolve(dirname(file), specifier);
      if (target !== DOMAIN_DIR && !target.startsWith(DOMAIN_DIR + sep)) {
        violations.push(`${specifier} (outside src/domain)`);
      }
    } else if (!ALLOWED_PACKAGES.has(packageName(specifier))) {
      violations.push(`${specifier} (package not allowed in domain)`);
    }
  }
  return violations.map((v) => `${relative(DOMAIN_DIR, file)}: ${v}`);
}

describe('domain layer boundary', () => {
  it('imports only domain modules and allowed pure packages', () => {
    const violations = listSourceFiles(DOMAIN_DIR).flatMap(findViolations);
    expect(violations).toEqual([]);
  });
});
