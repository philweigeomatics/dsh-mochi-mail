/**
 * Which calendar day an email belongs to.
 *
 * Node carries its own copy of the world's time zone rules, and an older copy can be
 * an hour out after a government changes them. The computer's clock is kept current by
 * the operating system, so the day is read from that clock whenever possible.
 */
import { execFile } from 'node:child_process';

const DAY_MINUTES = 1440;

const output = (file, args) => new Promise(resolve => {
  try {
    execFile(file, args, { encoding: 'utf8', timeout: 3000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout)));
  } catch { resolve(''); }
});

/** Minutes ahead of UTC on this computer's own clock. Node's own answer is the fallback. */
export async function clockOffset({ platform = process.platform, env = process.env, run = output, now = Date.now } = {}) {
  const node = -new Date(now()).getTimezoneOffset();
  if (platform !== 'win32') {
    const match = (await run('date', ['+%z'])).trim().match(/^([+-])(\d{2})(\d{2})$/);
    return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : node;
  }
  if (env.TZ) return node;
  const match = (await run(env.ComSpec || 'cmd.exe', ['/d', '/c', 'echo %TIME%'])).match(/^\s*(\d{1,2})\D(\d{2})\D(\d{2})/);
  if (!match || Number(match[1]) > 23) return node;
  const at = new Date(now());
  const ahead = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 60
    - (at.getUTCHours() * 60 + at.getUTCMinutes() + at.getUTCSeconds() / 60);
  const quarter = Math.round(ahead / 15) * 15;
  // The clock shows no date, so of the possible days take the one nearest to Node's answer.
  return [quarter - DAY_MINUTES, quarter, quarter + DAY_MINUTES].sort((a, b) => Math.abs(a - node) - Math.abs(b - node))[0];
}

export function validTimeZone(zone) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

const format = (at, timeZone) => {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(at).map(({ type, value }) => [type, value]));
  return {
    key: `${part.year}-${part.month}-${part.day}`,
    label: new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric' }).format(at),
  };
};

/** @returns {Promise<{key: string, label: string}>} for example 2026-12-27 and "Dec 27, 2026". */
export async function dayOf(when, timeZone = '', clock = clockOffset) {
  const time = Date.parse(when);
  const at = Number.isFinite(time) ? time : Date.now();
  if (timeZone && validTimeZone(timeZone)) return format(at, timeZone);
  return format(at + await clock() * 60_000, 'UTC');
}
