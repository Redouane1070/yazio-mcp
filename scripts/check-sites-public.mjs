// A focused leakage guard for this public source tree. No matching secret is printed.
// This complements, rather than replaces, GitHub secret scanning and review.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const forbidden = [];
const patterns = [
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{35,}\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bappgprj_[0-9a-f]{24,}\b/,
];
for (const file of files) {
  const base = file.split('/').at(-1);
  if (file.startsWith('.openai/') || (/^\.env(?:\.|$)/.test(base) && base !== '.env.example') || /^\.dev\.vars(?:\.|$)/.test(base) || /\.(pem|key|p12|pfx)$/.test(base)) { forbidden.push(file); continue; }
  if (!/\.(?:ts|js|mjs|cjs|json|ya?ml|md|txt|example)$/.test(base)) continue;
  const data = readFileSync(file, 'utf8');
  // Avoid reporting the scanner's own regular expressions as matches.
  if (file !== 'scripts/check-sites-public.mjs' && patterns.some((pattern) => pattern.test(data))) forbidden.push(file);
  if (base === '.env.example' && /^[ \t]*YAZIO_[A-Z_]+[ \t]*=[ \t]*[^ \t\r\n]/m.test(data)) forbidden.push(file);
}
if (forbidden.length) {
  console.error('Potential secret or private deployment file detected:', [...new Set(forbidden)].join(', '));
  process.exitCode = 1;
} else console.log('Public source leakage guard passed.');
