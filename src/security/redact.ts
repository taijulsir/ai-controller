const SECRET_ASSIGNMENT = /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|AUTH|CREDENTIAL)[A-Z0-9_]*)\s*([=:])\s*([^\s,;]+)/gi;
const TOKEN_PATTERNS: RegExp[] = [
  /\b\d{7,}:[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp_|github_pat_|glpat-)[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi,
];

export function redactSecrets(input: unknown): string {
  let value = input instanceof Error ? input.message : typeof input === "string" ? input : String(input);
  value = value.replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]");
  for (const pattern of TOKEN_PATTERNS) value = value.replace(pattern, "[REDACTED]");
  return value;
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string" || value instanceof Error) return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v)]));
  return value;
}
