import path from 'node:path';

import type { SkillInfo } from './plan-context';
import { type Ctx, type Pending, isInside, rel } from './plan-context';
import { pythonRoots } from './plan-py';
import { readPyProject, resolvePyModule } from './py-scan';

export const DEFAULT_TSX_VERSION = '4.23.15';

export type NodeManifest = {
  name: string;
  version: string;
  type: string | undefined;
  dependencies: Readonly<Record<string, string>>;
  // Repository-relative package.json files merged into the bundle manifest.
  sources: readonly string[];
};

export type PyManifest = {
  name: string;
  version: string;
  requiresPython: string;
  dependencies: readonly string[];
  scripts: Readonly<Record<string, string>>;
  modules: readonly string[];
  sources: readonly string[];
};

type PackageJson = {
  type?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const nearest = (ctx: Ctx, file: string, name: string): string | undefined => {
  const walk = (dir: string): string | undefined => {
    if (!isInside(ctx.repoRoot, dir)) return undefined;
    return ctx.deps.fs.kind(path.join(dir, name)) === 'file'
      ? path.join(dir, name)
      : walk(path.dirname(dir));
  };
  return walk(path.dirname(file));
};

// Merges the runtime dependencies of every package.json that owns an included TypeScript file (agentme-edr-006 rule 09).
export const planNodeManifest = (ctx: Ctx, files: readonly Pending[]): NodeManifest | undefined => {
  const code = files.filter((file) => file.kind === 'typescript');
  if (code.length === 0) return undefined;
  const manifests = [
    ...new Set(
      code
        .map((file) => nearest(ctx, file.source, 'package.json'))
        .filter((found) => found !== undefined),
    ),
  ];
  const parsed = manifests.map((manifest) => ({
    manifest,
    json: JSON.parse(ctx.deps.fs.readText(manifest)) as PackageJson,
  }));
  const merged = new Map<string, { version: string; from: string }>();
  for (const { manifest, json } of parsed) {
    for (const [name, version] of Object.entries(json.dependencies ?? {})) {
      const known = merged.get(name);
      if (known && known.version !== version) {
        ctx.blockers.push(
          `package ${name} has conflicting versions: ${known.version} (${rel(ctx, known.from)}) and ${version} (${rel(ctx, manifest)})`,
        );
      } else {
        merged.set(name, { version, from: manifest });
      }
    }
  }
  const tsx = parsed
    .map(({ json }) => json.devDependencies?.tsx ?? json.dependencies?.tsx)
    .find((version) => version !== undefined);
  const entries: (readonly [string, string])[] = [
    ...[...merged].map(([name, { version }]) => [name, version] as const),
    ['tsx', tsx ?? DEFAULT_TSX_VERSION],
  ];
  const dependencies = Object.fromEntries(entries);
  const types = new Set(parsed.map(({ json }) => json.type).filter((type) => type !== undefined));
  if (types.size > 1) ctx.blockers.push('package.json files disagree on "type"');
  return {
    name: `${ctx.primary.name}-bundle`,
    version: ctx.primary.version,
    type: [...types][0],
    dependencies: Object.fromEntries(
      Object.entries(dependencies).sort(([left], [right]) => left.localeCompare(right)),
    ),
    sources: manifests.map((manifest) => rel(ctx, manifest)),
  };
};

type PyProjectSeed = {
  project: string;
  scripts: Readonly<Record<string, string>>;
  name: string | null;
  version: string | null;
  requiresPython: string | null;
  dependencies: readonly string[];
};

export const pyProjectsOf = (ctx: Ctx, skill: SkillInfo): readonly string[] =>
  [
    path.join(skill.dir, 'scripts', 'pyproject.toml'),
    path.join(skill.dir, 'pyproject.toml'),
  ].filter((file) => ctx.deps.fs.kind(file) === 'file');

export const readPyProjects = (ctx: Ctx, projects: readonly string[]): readonly PyProjectSeed[] =>
  projects.flatMap((project) => {
    const info = readPyProject(ctx.deps.run, project);
    if ('error' in info) {
      ctx.blockers.push(`${rel(ctx, project)}: ${info.error}`);
      return [];
    }
    return [{ project, ...info }];
  });

const minVersion = (spec: string | null): number[] | undefined => {
  const match = /^>=\s*([\d.]+)/.exec(spec ?? '');
  return match ? match[1].split('.').map(Number) : undefined;
};

const higherPython = (specs: readonly (string | null)[]): string => {
  const parsed = specs.flatMap((spec) => {
    const version = minVersion(spec);
    return version && spec ? [{ spec, version }] : [];
  });
  const best = parsed.reduce<{ spec: string; version: number[] } | undefined>(
    (current, item) =>
      !current ||
      item.version
        .join('.')
        .localeCompare(current.version.join('.'), undefined, { numeric: true }) > 0
        ? item
        : current,
    undefined,
  );
  return best?.spec ?? '>=3.11';
};

const dependencyName = (spec: string): string =>
  /^[A-Za-z0-9_.-]+/.exec(spec)?.[0].toLowerCase().replaceAll('_', '-') ?? spec;

// Includes the module of every [project.scripts] entry and merges the pyproject files into one root file.
export const planPyManifest = (
  ctx: Ctx,
  seeds: readonly PyProjectSeed[],
  include: (module: string, from: string) => Pending | undefined,
): PyManifest | undefined => {
  if (seeds.length === 0) return undefined;
  const scripts = seeds.flatMap((seed) =>
    Object.entries(seed.scripts).flatMap(([command, entry]) => {
      const [dotted, func = 'main'] = entry.split(':');
      const found = resolvePyModule(ctx.deps.fs, pythonRoots(ctx, seed.project), dotted);
      const included = found && !found.isPackage ? include(found.file, seed.project) : undefined;
      if (!included) {
        ctx.blockers.push(
          `${rel(ctx, seed.project)}: entry point ${command} = ${entry} cannot be resolved`,
        );
        return [];
      }
      return [[command, `${included.target.slice(0, -'.py'.length)}:${func}`] as const];
    }),
  );
  const commands = scripts.map(([command]) => command);
  for (const command of commands.filter((command, index) => commands.indexOf(command) !== index))
    ctx.blockers.push(`command ${command} is defined by more than one pyproject.toml`);
  const dependencies = new Map<string, string>();
  for (const spec of seeds.flatMap((seed) => seed.dependencies)) {
    const name = dependencyName(spec);
    const known = dependencies.get(name);
    if (known && known !== spec)
      ctx.blockers.push(
        `python dependency ${name} has conflicting requirements: ${known} and ${spec}`,
      );
    else dependencies.set(name, spec);
  }
  return {
    name: `${ctx.primary.name}-bundle`,
    version: ctx.primary.version,
    requiresPython: higherPython(seeds.map((seed) => seed.requiresPython)),
    dependencies: [...dependencies.values()],
    scripts: Object.fromEntries(scripts),
    modules: [],
    sources: seeds.map((seed) => rel(ctx, seed.project)),
  };
};
