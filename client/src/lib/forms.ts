export type FieldErrors = Record<string, string>;

/** Error message of an unknown thrown value. */
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
