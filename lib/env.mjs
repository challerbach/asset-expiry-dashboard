import { readFileSync, existsSync } from 'node:fs';

// Reads .env without extra packages. On Vercel the values come from process.env.
export function loadEnv(file = '.env') {
  const env = { ...process.env };
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

export function makeRedactor(env) {
  const secrets = [env.AMPLIENCE_PAT, env.AMPLIENCE_CLIENT_SECRET].filter(Boolean);
  return (s) => secrets.reduce((t, x) => t.split(x).join('***'), String(s));
}
