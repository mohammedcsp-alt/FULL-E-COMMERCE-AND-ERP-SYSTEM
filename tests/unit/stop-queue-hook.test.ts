import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Stop hook (.claude/hooks/stop-queue.cjs). Each case runs the real script as a subprocess
 * against a temporary project directory containing its own MASTER_TASK_QUEUE.json.
 */
const HOOK = path.join(process.cwd(), '.claude', 'hooks', 'stop-queue.cjs');

type Task = { id: string; title?: string; status: string; priority?: unknown; dependencies?: string[]; acceptance?: string; verification_evidence?: string; blocker_reason?: string };

function runHook(tasks: Task[], opts: { stopHookActive?: boolean; noQueue?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-queue-'));
  if (!opts.noQueue) fs.writeFileSync(path.join(dir, 'MASTER_TASK_QUEUE.json'), JSON.stringify({ project: 't', tasks }));
  const res = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ stop_hook_active: opts.stopHookActive ?? false }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: 'utf8',
  });
  const out = res.stdout.trim();
  return {
    exitCode: res.status,
    stderr: res.stderr,
    blocked: out.length > 0,
    reason: out ? (JSON.parse(out).reason as string) : '',
    dir,
  };
}

const pending = (id: string, priority: unknown, extra: Partial<Task> = {}): Task => ({ id, title: `title ${id}`, status: 'pending', priority, dependencies: [], acceptance: 'ok', ...extra });
const done = (id: string, priority: unknown = 1): Task => ({ id, status: 'done', priority, dependencies: [], verification_evidence: 'verified' });

function nextIdOf(reason: string) {
  return /Next: (\S+) -/.exec(reason)?.[1];
}

describe('stop-queue hook: priority ordering', () => {
  it('orders numeric priorities ascending (regression: previously threw on localeCompare)', () => {
    const r = runHook([pending('A', 3), pending('B', 1), pending('C', 2)]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toMatch(/TypeError|localeCompare/);
    expect(r.blocked).toBe(true);
    expect(nextIdOf(r.reason)).toBe('B');
  });

  it('orders string priorities such as P1 and P2', () => {
    const r = runHook([pending('A', 'P2'), pending('B', 'P1'), pending('C', 'p3')]);
    expect(nextIdOf(r.reason)).toBe('B');
  });

  it('handles mixed numeric and string priorities on one scale', () => {
    const r = runHook([pending('A', 2), pending('B', 'P1'), pending('C', '0')]);
    expect(nextIdOf(r.reason)).toBe('C');
    const r2 = runHook([pending('A', 2), pending('B', 'P1')]);
    expect(nextIdOf(r2.reason)).toBe('B');
  });

  it('ranks missing and invalid priorities last, keeping queue order among them', () => {
    const r = runHook([pending('A', undefined), pending('B', 'high'), pending('C', null), pending('D', 4)]);
    expect(r.exitCode).toBe(0);
    expect(nextIdOf(r.reason)).toBe('D');
    const allInvalid = runHook([pending('X', undefined), pending('Y', 'urgent')]);
    expect(nextIdOf(allInvalid.reason)).toBe('X');
  });

  it('ignores dependency-blocked pending tasks when choosing the next task', () => {
    const r = runHook([pending('A', 1, { dependencies: ['Z'] }), pending('Z', 5), pending('B', 2)]);
    // A (priority 1) waits on Z, so it is not executable; the lowest-ranked executable task is B (2).
    expect(nextIdOf(r.reason)).toBe('B');
  });
});

describe('stop-queue hook: task states', () => {
  it('blocks the stop when a pending executable task exists', () => {
    const r = runHook([done('D1'), pending('P1', 1)]);
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain('1 executable pending task');
  });

  it('allows the stop when the only pending task is blocked by a dependency', () => {
    const r = runHook([pending('A', 1, { dependencies: ['missing-dep'] })]);
    expect(r.blocked).toBe(false);
    expect(r.stderr).toContain('no executable tasks');
  });

  it('allows the stop when tasks are explicitly blocked and nothing else is executable', () => {
    const r = runHook([{ id: 'B1', status: 'blocked', priority: 1, blocker_reason: 'owner decision' }]);
    expect(r.blocked).toBe(false);
    expect(r.stderr).toContain('blocked: 1');
  });

  it('allows the stop for a completed queue', () => {
    const r = runHook([done('A', 1), done('B', 'P2')]);
    expect(r.blocked).toBe(false);
    expect(r.exitCode).toBe(0);
  });

  it('refuses done tasks that lack verification evidence', () => {
    const r = runHook([{ id: 'X', status: 'done', priority: 1 }]);
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain('without verification evidence: X');
  });

  it('allows the stop, without crashing, when the queue file is missing', () => {
    const r = runHook([], { noQueue: true });
    expect(r.exitCode).toBe(0);
    expect(r.blocked).toBe(false);
    expect(r.stderr).toContain('queue unreadable');
  });
});

describe('stop-queue hook: no-progress detection', () => {
  it('blocks once, then allows the stop when the queue has not changed since the last block', () => {
    const tasks = [pending('A', 2), pending('B', 1)];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-queue-np-'));
    fs.writeFileSync(path.join(dir, 'MASTER_TASK_QUEUE.json'), JSON.stringify({ project: 't', tasks }));
    const call = (active: boolean) =>
      spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({ stop_hook_active: active }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
        encoding: 'utf8',
      });
    const first = call(false);
    expect(first.stdout).toContain('"decision":"block"');
    const second = call(true);
    expect(second.stdout.trim()).toBe('');
    expect(second.stderr).toContain('no queue progress');
  });

  it('blocks again after the queue progresses', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-queue-np2-'));
    const write = (tasks: Task[]) => fs.writeFileSync(path.join(dir, 'MASTER_TASK_QUEUE.json'), JSON.stringify({ project: 't', tasks }));
    const call = (active: boolean) =>
      spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ stop_hook_active: active }), env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: 'utf8' });
    write([pending('A', 2), pending('B', 1)]);
    expect(call(false).stdout).toContain('"decision":"block"');
    write([done('B', 1), pending('A', 2)]);
    const next = call(true);
    expect(next.stdout).toContain('"decision":"block"');
    expect(nextIdOf(JSON.parse(next.stdout).reason)).toBe('A');
  });
});
