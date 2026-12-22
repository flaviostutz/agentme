import path from 'node:path';

import { usageError } from '../shared/errors';

import { parseArgs, type ParsedArgs, printHelpIfRequested, requireString } from './args';
import { normalizeTitle } from './candidates';
import { readJsonFile, writeJsonFile } from './model';
import type { Deps } from './ports';
import { PRESETS } from './ratio';
import { asEnum } from './validate';

const USAGE =
  'graph --root-dir <dir> --action init|add-child|link|set-status|next|show|raise-limits [action flags]';

export const STATUSES = [
  'planned',
  'protocol',
  'running',
  'waiting-children',
  'synthesizing',
  'done',
  'paused',
] as const;
export type NodeStatus = (typeof STATUSES)[number];
export const DEFAULT_LIMITS = { maxDepth: 3, maxNodes: 10 } as const;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export type GraphNode = {
  id: string;
  question: string;
  depth: number;
  status: NodeStatus;
  resumeStatus: NodeStatus | null;
  phase: number;
  preset: (typeof PRESETS)[number];
  delegatedConcept: string | null;
  created: string;
};

export type Graph = {
  version: 1;
  root: string;
  limits: { maxDepth: number; maxNodes: number };
  nodes: GraphNode[];
  edges: { parent: string; child: string }[];
};

type Outcome = { code: number; payload: Record<string, unknown> };

const graphFile = (rootDir: string): string => path.join(rootDir, 'graph.json');

export const loadGraph = (deps: Deps, rootDir: string): Graph => {
  const file = graphFile(rootDir);
  if (!deps.files.exists(file))
    throw usageError(`no graph.json in ${rootDir}; run --action init first`);
  return readJsonFile(deps.files, file, undefined) as Graph;
};

const saveGraph = (deps: Deps, rootDir: string, graph: Graph): void => {
  writeJsonFile(deps.files, graphFile(rootDir), graph);
};

const slug = (parsed: ParsedArgs, name: string): string => {
  const value = requireString(parsed, name, USAGE);
  if (!SLUG.test(value) || value.length > 60)
    throw usageError(`--${name} must be a lowercase kebab-case slug up to 60 characters`);
  return value;
};

const nodeOf = (graph: Graph, id: string): GraphNode => {
  const node = graph.nodes.find((item) => item.id === id);
  if (node === undefined) throw usageError(`node not found: ${id}`);
  return node;
};

export const childrenOf = (graph: Graph, id: string): string[] =>
  graph.edges.filter((edge) => edge.parent === id).map((edge) => edge.child);

// True when `ancestor` can reach `id` through parent -> child edges.
export const reaches = (graph: Graph, ancestor: string, id: string): boolean => {
  const stack = [ancestor];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() ?? '';
    if (current === id) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...childrenOf(graph, current));
  }
  return false;
};

const makeNode = (
  deps: Deps,
  id: string,
  question: string,
  depth: number,
  preset: GraphNode['preset'],
  concept: string | null,
): GraphNode => ({
  id,
  question,
  depth,
  status: 'planned',
  resumeStatus: null,
  phase: 0,
  preset,
  delegatedConcept: concept,
  created: deps.clock.today(),
});

const presetOf = (parsed: ParsedArgs, fallback: GraphNode['preset']): GraphNode['preset'] =>
  typeof parsed['preset'] === 'string' ? asEnum(parsed['preset'], PRESETS, '--preset') : fallback;

const init = (deps: Deps, rootDir: string, parsed: ParsedArgs): Outcome => {
  const id = slug(parsed, 'id');
  const question = requireString(parsed, 'question', USAGE);
  if (deps.files.exists(graphFile(rootDir))) {
    const existing = loadGraph(deps, rootDir);
    if (existing.root === id) return { code: 0, payload: { status: 'exists', root: id } };
    throw usageError(`graph.json already exists with root ${existing.root}`);
  }
  const graph: Graph = {
    version: 1,
    root: id,
    limits: { ...DEFAULT_LIMITS },
    nodes: [makeNode(deps, id, question, 0, presetOf(parsed, 'standard'), null)],
    edges: [],
  };
  deps.files.mkdirp(path.join(rootDir, id, 'data'));
  saveGraph(deps, rootDir, graph);
  return { code: 0, payload: { status: 'created', root: id, dir: path.join(rootDir, id) } };
};

const link = (graph: Graph, parent: string, child: string): Outcome | undefined => {
  if (parent === child || reaches(graph, child, parent)) {
    return {
      code: 2,
      payload: {
        status: 'cycle',
        message: `linking ${child} under ${parent} would create a cycle`,
      },
    };
  }
  if (!graph.edges.some((edge) => edge.parent === parent && edge.child === child))
    graph.edges.push({ parent, child });
  return undefined;
};

const addChild = (deps: Deps, rootDir: string, parsed: ParsedArgs): Outcome => {
  const graph = loadGraph(deps, rootDir);
  const parent = nodeOf(graph, slug(parsed, 'parent'));
  const question = requireString(parsed, 'question', USAGE);
  const duplicate = graph.nodes.find(
    (node) => normalizeTitle(node.question) === normalizeTitle(question),
  );
  if (duplicate !== undefined) {
    const failed = link(graph, parent.id, duplicate.id);
    if (failed !== undefined) return failed;
    saveGraph(deps, rootDir, graph);
    return {
      code: 0,
      payload: { status: 'linked', id: duplicate.id, message: 'same question as an existing node' },
    };
  }
  const id = slug(parsed, 'id');
  if (graph.nodes.some((node) => node.id === id)) throw usageError(`node id already used: ${id}`);
  if (graph.nodes.length >= graph.limits.maxNodes) {
    return { code: 3, payload: { status: 'limit-nodes', limit: graph.limits.maxNodes } };
  }
  if (parent.depth + 1 > graph.limits.maxDepth) {
    return { code: 3, payload: { status: 'limit-depth', limit: graph.limits.maxDepth } };
  }
  const concept = requireString(parsed, 'concept', USAGE);
  graph.nodes.push(
    makeNode(deps, id, question, parent.depth + 1, presetOf(parsed, parent.preset), concept),
  );
  graph.edges.push({ parent: parent.id, child: id });
  deps.files.mkdirp(path.join(rootDir, id, 'data'));
  saveGraph(deps, rootDir, graph);
  return {
    code: 0,
    payload: { status: 'added', id, depth: parent.depth + 1, dir: path.join(rootDir, id) },
  };
};

const linkAction = (deps: Deps, rootDir: string, parsed: ParsedArgs): Outcome => {
  const graph = loadGraph(deps, rootDir);
  const parent = nodeOf(graph, slug(parsed, 'parent')).id;
  const child = nodeOf(graph, slug(parsed, 'child')).id;
  const failed = link(graph, parent, child);
  if (failed !== undefined) return failed;
  saveGraph(deps, rootDir, graph);
  return { code: 0, payload: { status: 'linked', parent, child } };
};

const setStatus = (deps: Deps, rootDir: string, parsed: ParsedArgs): Outcome => {
  const graph = loadGraph(deps, rootDir);
  const node = nodeOf(graph, slug(parsed, 'id'));
  const status = asEnum(requireString(parsed, 'status', USAGE), STATUSES, '--status');
  if (status === 'paused') {
    if (node.status !== 'paused') node.resumeStatus = node.status;
  } else {
    node.resumeStatus = null;
  }
  node.status = status;
  if (typeof parsed['phase'] === 'string') {
    const phase = Number(parsed['phase']);
    if (!Number.isInteger(phase) || phase < 0 || phase > 4)
      throw usageError('--phase must be 0 to 4');
    node.phase = phase;
  }
  saveGraph(deps, rootDir, graph);
  return { code: 0, payload: { status: 'updated', node } };
};

// Depth-first, children before parents: the first unfinished node whose children are done.
export const nextNode = (graph: Graph): GraphNode | undefined => {
  const visited = new Set<string>();
  const visit = (id: string): GraphNode | undefined => {
    if (visited.has(id)) return undefined;
    visited.add(id);
    for (const child of childrenOf(graph, id)) {
      const found = visit(child);
      if (found !== undefined) return found;
    }
    const node = graph.nodes.find((item) => item.id === id);
    return node !== undefined && node.status !== 'done' ? node : undefined;
  };
  return visit(graph.root);
};

export const renderTree = (graph: Graph): string => {
  const lines: string[] = [];
  const walk = (id: string, indent: string, trail: ReadonlySet<string>): void => {
    const node = graph.nodes.find((item) => item.id === id);
    if (node === undefined) return;
    const paused = node.status === 'paused' ? ` (resume: ${node.resumeStatus ?? 'planned'})` : '';
    lines.push(
      `${indent}${node.id} [${node.status}${paused}, phase ${node.phase}, ${node.preset}] ${node.question}`,
    );
    for (const child of childrenOf(graph, id)) {
      if (!trail.has(child)) walk(child, `${indent}  `, new Set([...trail, child]));
    }
  };
  walk(graph.root, '', new Set([graph.root]));
  return `${lines.join('\n')}\n`;
};

const raiseLimits = (deps: Deps, rootDir: string, parsed: ParsedArgs): Outcome => {
  const graph = loadGraph(deps, rootDir);
  for (const [flag, key, max] of [
    ['max-depth', 'maxDepth', 6],
    ['max-nodes', 'maxNodes', 40],
  ] as const) {
    const value = parsed[flag];
    if (value === undefined) continue;
    const parsedValue = Number(value);
    if (!Number.isInteger(parsedValue) || parsedValue < graph.limits[key] || parsedValue > max) {
      throw usageError(`--${flag} must be an integer from ${graph.limits[key]} to ${max}`);
    }
    graph.limits[key] = parsedValue;
  }
  saveGraph(deps, rootDir, graph);
  return { code: 0, payload: { status: 'updated', limits: graph.limits } };
};

export const runGraph = (argv: readonly string[], deps: Deps): number => {
  if (
    printHelpIfRequested(
      argv,
      USAGE,
      deps.output,
      'graph --root-dir .tmp/perform-literature-review/my-topic --action init --id my-topic --question "<question>" --preset standard',
      'graph --root-dir .tmp/perform-literature-review/my-topic --action show',
    )
  ) {
    return 0;
  }
  const parsed = parseArgs(argv);
  const rootDir = requireString(parsed, 'root-dir', USAGE);
  const action = requireString(parsed, 'action', USAGE);
  if (action === 'show') {
    deps.output.out(renderTree(loadGraph(deps, rootDir)));
    return 0;
  }
  const handlers: Record<string, (d: Deps, r: string, p: ParsedArgs) => Outcome> = {
    init,
    'add-child': addChild,
    link: linkAction,
    'set-status': setStatus,
    'raise-limits': raiseLimits,
    next: (d, r) => {
      const node = nextNode(loadGraph(d, r));
      return node === undefined
        ? { code: 0, payload: { status: 'complete' } }
        : { code: 0, payload: { status: 'next', node, dir: path.join(r, node.id) } };
    },
  };
  const handler = handlers[action];
  if (handler === undefined) throw usageError(`unknown --action ${action}. Usage: ${USAGE}`);
  const outcome = handler(deps, rootDir, parsed);
  deps.output.out(`${JSON.stringify(outcome.payload)}\n`);
  return outcome.code;
};
