export function validateGitRef(value: string, label = "Git reference"): string {
  if (!value || value.startsWith("-") || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
}

export function validateCommitHash(value: string): string {
  if (!/^[0-9a-fA-F]{4,40}$/.test(value)) throw new Error("Commit hash is invalid.");
  return value;
}
