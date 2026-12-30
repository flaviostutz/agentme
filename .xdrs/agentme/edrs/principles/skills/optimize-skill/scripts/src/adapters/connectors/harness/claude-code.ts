import { createHash } from 'node:crypto';

import type { Activation, Call, Trace, Turn } from '../../../app/trace';
import { TRACE_SCHEMA_VERSION } from '../../../shared/constants';

// Converts a Claude Code session log (jsonl, one entry per content block) into the neutral trace.
// Entries of one model message share message.id and an identical usage, so a turn is one message.
type MutableCall = { -readonly [K in keyof Call]: Call[K] };
type MutableTurn = Omit<{ -readonly [K in keyof Turn]: Turn[K] }, 'calls'> & {
  calls: MutableCall[];
};

type Block = Record<string, unknown>;

const EMPTY_RESULT = /^\s*(\[\]|\{\}|no (matches|files|results) found.*)?\s*$/is;
const SKILL_MD_TOKEN = /(?:^|\/)([a-z0-9][a-z0-9-]*)\/SKILL\.md$/;
const GLOB_CHARS = /[*?{}[\]]/;
const READER_COMMAND = /\b(cat|head|tail|sed|less|bat|nl)\b/;
const SCRIPT_NAME = /[\w./-]+\.(?:ts|py|sh|js|md)\b/g;
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit']);

const asRecord = (v: unknown): Block => (typeof v === 'object' && v !== null ? (v as Block) : {});

const asBlocks = (v: unknown): Block[] => (Array.isArray(v) ? v.map((x) => asRecord(x)) : []);

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const resultSize = (content: unknown): { chars: number; text: string } => {
  const text =
    typeof content === 'string'
      ? content
      : asBlocks(content)
          .map((b) => (typeof b.text === 'string' ? b.text : ''))
          .join('');
  return { chars: text.length, text };
};

const touchedBy = (tool: string, input: Block): string[] => {
  if (FILE_TOOLS.has(tool) && typeof input.file_path === 'string') {
    return [input.file_path];
  }
  return tool === 'Bash' && typeof input.command === 'string'
    ? (input.command.match(SCRIPT_NAME) ?? [])
    : [];
};

// Only whole, glob-free path tokens count, so `ls skills/*/SKILL.md` is not an activation.
const skillNamesIn = (text: string): string[] =>
  text
    .split(/[\s'"]+/)
    .filter((token) => !GLOB_CHARS.test(token))
    .flatMap((token) => SKILL_MD_TOKEN.exec(token)?.[1] ?? []);

const namesRead = (tool: string, input: Block): string[] => {
  if (tool === 'Read' && typeof input.file_path === 'string') {
    return skillNamesIn(input.file_path);
  }
  const { command } = input;
  return tool === 'Bash' && typeof command === 'string' && READER_COMMAND.test(command)
    ? skillNamesIn(command)
    : [];
};

const activationsOf = (tool: string, input: Block, turn: number): Activation[] => {
  if (tool === 'Skill' && typeof input.skill === 'string') {
    return [{ name: input.skill, turn, via: 'skill-tool' }];
  }
  const names = namesRead(tool, input);
  return names.map((name) => ({ name, turn, via: 'file-read' as const }));
};

export const parseClaudeCode = async (lines: AsyncIterable<string>): Promise<Trace> => {
  const turnsById = new Map<string, MutableTurn>();
  const turns: MutableTurn[] = [];
  const callsById = new Map<string, MutableCall>();
  const activations: Activation[] = [];
  let malformed = 0;

  const addAssistant = (entry: Block): void => {
    const message = asRecord(entry.message);
    const id = typeof message.id === 'string' ? message.id : String(entry.uuid ?? turns.length);
    const turn =
      turnsById.get(id) ??
      ((): MutableTurn => {
        const usage = asRecord(message.usage);
        const created: MutableTurn = {
          index: turns.length,
          startMs: Date.parse(String(entry.timestamp)) || 0,
          sidechain: entry.isSidechain === true,
          inTokens:
            num(usage.input_tokens) +
            num(usage.cache_creation_input_tokens) +
            num(usage.cache_read_input_tokens),
          outTokens: num(usage.output_tokens),
          calls: [],
        };
        turnsById.set(id, created);
        turns.push(created);
        return created;
      })();
    for (const block of asBlocks(message.content).filter((b) => b.type === 'tool_use')) {
      const tool = String(block.name);
      const input = asRecord(block.input);
      const call: MutableCall = {
        tool,
        argKeys: Object.keys(input),
        argHash: createHash('sha1').update(JSON.stringify(input)).digest('hex').slice(0, 8),
        resultChars: 0,
        error: false,
        empty: false,
        touched: touchedBy(tool, input),
      };
      turn.calls.push(call);
      callsById.set(String(block.id), call);
      activations.push(...activationsOf(tool, input, turn.index));
    }
  };

  const addResults = (entry: Block): void => {
    for (const block of asBlocks(asRecord(entry.message).content).filter(
      (b) => b.type === 'tool_result',
    )) {
      const call = callsById.get(String(block.tool_use_id));
      if (call !== undefined) {
        const { chars, text } = resultSize(block.content);
        call.resultChars = chars;
        call.error = block.is_error === true;
        call.empty = EMPTY_RESULT.test(text);
      }
    }
  };

  for await (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    try {
      const entry = asRecord(JSON.parse(line));
      if (entry.type === 'assistant') {
        addAssistant(entry);
      } else if (entry.type === 'user') {
        addResults(entry);
      }
    } catch {
      malformed += 1;
    }
  }
  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    harness: 'claude-code',
    malformedLines: malformed,
    activations,
    turns,
  };
};
