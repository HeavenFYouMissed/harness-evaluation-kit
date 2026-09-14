const SECRET_ENV = [
  "CURSOR_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
];

const PATTERNS = [
  /cursor_[A-Za-z0-9_-]{16,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /crsr_[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._\-]+/gi,
];

export function collectSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values: string[] = [];
  for (const key of SECRET_ENV) {
    const value = env[key];
    if (value && value.length > 4) values.push(value);
  }
  return values;
}

export function redact(text: string, extra: string[] = []): string {
  let next = text;
  for (const value of [...collectSecretValues(), ...extra]) {
    if (!value) continue;
    next = next.split(value).join("[REDACTED]");
  }
  for (const pattern of PATTERNS) {
    next = next.replace(pattern, "[REDACTED]");
  }
  return next;
}

export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = redactDeep(inner);
    }
    return out as T;
  }
  return value;
}
