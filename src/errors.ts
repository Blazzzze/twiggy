/**
 * One error type for the whole domain layer. REST maps it to an HTTP status,
 * MCP maps it to a tool result with isError=true and the same code.
 */
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public hint?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
  toJSON() {
    return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}), ...(this.details ? { details: this.details } : {}) };
  }
}

export const notFound = (what: string, id?: string) =>
  new AppError("NOT_FOUND", `${what}${id ? ` '${id}'` : ""} not found`, 404);
