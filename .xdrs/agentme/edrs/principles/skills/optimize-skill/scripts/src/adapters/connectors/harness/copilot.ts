import { createHash } from 'node:crypto';

import type { Activation, Call, Trace, Turn } from '../../../app/trace';
import { TRACE_SCHEMA_VERSION } from '../../../shared/constants';

// Converts a Copilot session log (events.jsonl) into the neutral trace.
// One assistant.message is one turn and its toolRequests are the batch; the
// session.usage_record that follows an assistant.message carries that turn's tokens.
type MutableCall = { -readonly [K in keyof Call]: Call[K] };
type MutableTurn = Omit<{ -readonly [K in keyof Turn]: Turn[K] }, 'calls'> & {
  calls: MutableCall[];
};

type Block = Record<string, unknown>;

const EMPTY_RESULT = /^\s*(\[\]|\{\}|no (matches|files|results) found.*)?\s*$/is;
const SKILL_MD_PATH = /(?:^|\/)skills\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/;
const SCRIPT_NAME = /[\w./-]+\.(?:ts|py|sh|js|md)\b/g;
const PATH_KEYS = ['path', 'paths', 'file'];

const asRecord = (v: unknown): Block => (typeof v === 'object' && v !== null ? (v as Block) : {});

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const resultText = (data: Block): string => {
  const { content } = asRecord(data.result);
  return typeof content === 'string' ? content : '';
};

const touchedBy = (tool: string, args: Block): string[] => {
  const paths = PATH_KEYS.flatMap((key) => {
    const value = args[key];
    return typeof value === 'string' ? [value] : [];
  });
  const scripts =
    tool === 'bash' && typeof args.command === 'string'
      ? (args.command.match(SCRIPT_NAME) ?? [])
      : [];
  return [...paths, ...scripts];
};

const activationsOf = (tool: string, args: Block, turn: number): Activation[] => {
  if (tool === 'skill' && typeof args.skill === 'string') {
    return [{ name: args.skill, turn, via: 'skill-tool' }];
  }
  const name =
    tool === 'view' && typeof args.path === 'string'
      ? SKILL_MD_PATH.exec(args.path)?.[1]
      : undefined;
  return name === undefined ? [] : [{ name, turn, via: 'file-read' }];
};

const toCall = (request: Block, complete: Block | undefined): MutableCall => {
  const args = asRecord(request.arguments);
  const text = complete === undefined ? '' : resultText(complete);
  const sortedArgs = Object.fromEntries(
    Object.entries(args).sort(([a], [b]) => a.localeCompare(b)),
  );
  const tool = String(request.name ?? '?');
  return {
    tool,
    argKeys: Object.keys(args).sort(),
    argHash: createHash('sha1').update(JSON.stringify(sortedArgs)).digest('hex').slice(0, 8),
    resultChars: text.length,
    error: complete?.success === false,
    empty: EMPTY_RESULT.test(text),
    touched: touchedBy(tool, args),
  };
};

export const parseCopilot = async (lines: AsyncIterable<string>): Promise<Trace> => {
  const turns: MutableTurn[] = [];
  const activations: Activation[] = [];
  const requestsByTurn: { turn: MutableTurn; requests: Block[] }[] = [];
  const completes = new Map<string, Block>();
  let lastTurn: MutableTurn | undefined;
  let malformed = 0;

  for await (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    try {
      const event = asRecord(JSON.parse(line));
      const data = asRecord(event.data);
      if (event.type === 'assistant.message') {
        const turn: MutableTurn = {
          index: turns.length,
          startMs: Date.parse(String(event.timestamp)) || 0,
          sidechain: false,
          inTokens: 0,
          outTokens: 0,
          calls: [],
        };
        const requests = Array.isArray(data.toolRequests)
          ? data.toolRequests.map((r: unknown) => asRecord(r))
          : [];
        turns.push(turn);
        requestsByTurn.push({ turn, requests });
        lastTurn = turn;
        for (const request of requests) {
          activations.push(
            ...activationsOf(String(request.name), asRecord(request.arguments), turn.index),
          );
        }
      } else if (event.type === 'tool.execution_complete') {
        completes.set(String(data.toolCallId), data);
      } else if (event.type === 'session.usage_record' && lastTurn !== undefined) {
        const usage = asRecord(data.usage);
        lastTurn.inTokens = num(usage.inputTokens);
        lastTurn.outTokens = num(usage.outputTokens);
      }
    } catch {
      malformed += 1;
    }
  }

  for (const { turn, requests } of requestsByTurn) {
    turn.calls = requests.map((request) =>
      toCall(request, completes.get(String(request.toolCallId))),
    );
  }
  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    harness: 'copilot',
    malformedLines: malformed,
    activations,
    turns,
  };
};
