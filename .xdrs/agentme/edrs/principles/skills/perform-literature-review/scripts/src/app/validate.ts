import { usageError } from '../shared/errors';

// Hand-written validators for judgement files the LLM writes (agentme-edr-005 rule 12).

export type Obj = Record<string, unknown>;

export const asObject = (value: unknown, where: string): Obj => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw usageError(`${where} must be an object`);
  }
  return value as Obj;
};

export const asArray = (value: unknown, where: string): unknown[] => {
  if (!Array.isArray(value)) throw usageError(`${where} must be an array`);
  return value;
};

export const asString = (value: unknown, where: string): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw usageError(`${where} must be a non-empty string`);
  }
  return value;
};

export const optString = (value: unknown, where: string): string | undefined =>
  value === undefined || value === null ? undefined : asString(value, where);

export const optNumber = (value: unknown, where: string): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw usageError(`${where} must be a number`);
  }
  return value;
};

export const optBoolean = (value: unknown, where: string): boolean | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw usageError(`${where} must be true or false`);
  return value;
};

export const asEnum = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  where: string,
): T => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw usageError(`${where} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
};

export const asSourceId = (value: unknown, where: string): string => {
  const text = asString(value, where);
  if (!/^S\d+$/u.test(text)) throw usageError(`${where} must look like S12`);
  return text;
};

export const parseJson = (text: string, where: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw usageError(`${where} is not valid JSON`);
  }
};
