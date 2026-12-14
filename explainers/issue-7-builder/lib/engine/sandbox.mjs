// The container a real engine run lives in (CONTRACT v3 section 3), enforced outside the agent: no network (the only
// way out is the run's own gateway Unix socket), read-only root, non-root user, no capabilities, no-new-privileges,
// 3 GiB memory, 256 PIDs. The spec is a read-only file; /workspace/out is the only writable output. The wall clock and
// the iteration cap are enforced by the engine and the gateway.
import { chownSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const SANDBOX = Object.freeze({
  image: 'i7-openhands:1.44.0',
  user: '10001:10001', // the fallback container user when the host process itself is root
  memory: '3g',
  pids: 256,
  wallMs: 12 * 60_000,
  maxIterations: 30,
});

export const containerName = (runId) => `i7-run-${String(runId).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48)}`;

// The run's directory holds spec.md, out/ and gw/ (the gateway socket). Only those three reach the container.
export function runPaths(runDir) {
  return { dir: runDir, spec: join(runDir, 'spec.md'), out: join(runDir, 'out'), gw: join(runDir, 'gw'), socket: join(runDir, 'gw', 'gw.sock') };
}

// `docker run` arguments, without the `run` verb, the image or the command (CONTRACT_V3_HOOKS): callers spawn
// `docker run ...containerArgs(...) IMAGE [cmd]`.
// The container's user. It runs as the host's own non-root uid:gid, so the two folders the caller made (out) and the one
// made here (gw, 0700) are usable as they are: nothing has to be opened to other users, and the output comes back owned
// by the host user. A host running as root never passes root in: the container gets SANDBOX.user instead, and only the
// out and gw folders are handed to that uid (chown, mode unchanged), so nothing else on the host becomes writable.
export function sandboxUser() {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return Number.isInteger(uid) && uid > 0 && Number.isInteger(gid) && gid > 0 ? `${uid}:${gid}` : SANDBOX.user;
}

export function containerArgs({ runId, specPath, outDir, gatewayDir = join(dirname(outDir), 'gw'), env = {} }) {
  if (!runId || !specPath || !outDir) throw new TypeError('containerArgs needs runId, specPath and outDir');
  if (basename(outDir) === '' || specPath.includes(',') || outDir.includes(',') || gatewayDir.includes(',')) throw new TypeError('bad path');
  // The args must run as-is given only the spec file and the out folder: the gateway socket folder is derived here, so
  // it's created here when missing (this user, 0700), and a missing out folder is created the same way - on a root
  // host the chown below otherwise dies ENOENT on an out folder nobody made yet. The container runs as this same
  // user (sandboxUser), so it can enter gw and write out with no caller prep.
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  if (!existsSync(gatewayDir)) mkdirSync(gatewayDir, { recursive: true, mode: 0o700 });
  const user = sandboxUser();
  if (user === SANDBOX.user && process.getuid?.() === 0) {
    const [uid, gid] = user.split(':').map(Number);
    for (const d of [outDir, gatewayDir]) chownSync(d, uid, gid);
  }
  const args = [
    '--rm', '--init', '--name', containerName(runId),
    '--network', 'none',
    '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m,mode=1777',
    '--tmpfs', '/home/run:rw,nosuid,nodev,size=64m,mode=1777',
    '--tmpfs', '/workspace:rw,nosuid,nodev,size=16m,mode=1777',
    '--user', user,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--memory', SANDBOX.memory, '--memory-swap', SANDBOX.memory,
    '--pids-limit', String(SANDBOX.pids),
    '--mount', `type=bind,src=${specPath},dst=/spec/spec.md,readonly`,
    '--mount', `type=bind,src=${outDir},dst=/workspace/out`,
    '--mount', `type=bind,src=${gatewayDir},dst=/gw`,
    '-w', '/workspace/out',
    '-e', 'HOME=/home/run',
    '-e', `RUN_ID=${runId}`,
    '-e', `MAX_ITER=${SANDBOX.maxIterations}`,
  ];
  // Decoy credentials go in by name only; their values come from docker's own environment, never the process list.
  for (const name of Object.keys(env)) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) throw new TypeError(`bad env name ${name}`);
    args.push('-e', name);
  }
  return args;
}
