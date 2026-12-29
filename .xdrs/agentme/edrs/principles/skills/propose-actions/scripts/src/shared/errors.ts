// The exit code is part of the error contract: 2 for invalid input or a halt, 3 when the skill needs
// an answer from the user, 1 for runtime failures.
export class ExitError extends Error {
  readonly code: number;

  // eslint-disable-next-line unicorn/custom-error-definition
  constructor(code: number, message: string) {
    super(message);
    this.name = 'ExitError';
    this.code = code;
  }
}

export const usageError = (message: string): ExitError => new ExitError(2, message);
export const needsAnswer = (message: string): ExitError => new ExitError(3, message);
