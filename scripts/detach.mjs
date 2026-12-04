/**
 * Starts a long job as a process of its own, outliving whatever launched it.
 *
 * Written because the Gmail re-judge kept dying mid-run: it was being started
 * from a shell that the editor tears down, and a child dies with its parent.
 * `detached` puts the child in its own process group and `unref` lets this
 * launcher exit without waiting, so the job survives the terminal, the
 * session, and the editor closing. Only the laptop sleeping stops it now.
 *
 *   node scripts/detach.mjs <logfile> <command> [args...]
 *
 * Prints the pid. Watch it with: tail -f <logfile>
 */

import { spawn } from "node:child_process";
import { openSync, writeFileSync } from "node:fs";

const [log, command, ...args] = process.argv.slice(2);
if (!log || !command) {
  console.error("Usage: detach.mjs <logfile> <command> [args...]");
  process.exit(1);
}

/* Opened append-only and handed straight to the child, so the output keeps
   arriving after this process is gone - a pipe would close with it. */
const out = openSync(log, "a");

const child = spawn(command, args, {
  detached: true,
  stdio: ["ignore", out, out],
  windowsHide: true,
  cwd: process.cwd(),
});

writeFileSync(`${log}.pid`, String(child.pid));
child.unref();

console.log(`pid ${child.pid} -> ${log}`);
