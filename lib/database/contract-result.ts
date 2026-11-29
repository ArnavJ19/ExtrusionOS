import type { z } from "zod";

export function readContract<T extends z.ZodTypeAny>(
  result: { data: unknown; error: unknown },
  schema: T,
  label: string
): z.output<T> {
  if (result.error) throw result.error;
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) {
    throw new Error(`${label} returned an invalid response. Reload and try again.`);
  }
  return parsed.data;
}
