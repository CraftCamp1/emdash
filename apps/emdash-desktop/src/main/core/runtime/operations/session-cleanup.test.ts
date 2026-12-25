import {
  formatHostRef,
  hostRef,
  LOCAL_HOST_REF,
  type HostRef,
} from '@emdash/core/primitives/host/api';
import { err, ok } from '@emdash/shared';
import { describe, expect, it, vi } from 'vitest';
import { hostFileRefFromNativePath } from '@core/primitives/desktop-runtime/api';
import {
  killLifecycleAcpSessions,
  killLifecycleTerminalSessions,
  type LifecycleSessionTargets,
} from './session-cleanup';

const db = {} as never;
const targets: LifecycleSessionTargets = {
  acpConversationIds: ['acp-1'],
  tuiConversationIds: ['tui-1'],
  terminalSessionIds: ['project-1:task-1:terminal-1'],
  tmuxSessionIdentities: ['project-1:task-1:terminal-1'],
};

function sessionRuntimes() {
  return {
    acp: { terminate: vi.fn(async () => ok(undefined)) },
    tuiAgents: { delete: vi.fn(async () => ok(undefined)) },
    terminals: {
      kill: vi.fn(async () => ok(undefined)),
      killTmuxSessions: vi.fn(async () => ok(undefined)),
    },
  };
}

function hosts() {
  const local = sessionRuntimes();
  const remote = sessionRuntimes();
  const client = vi.fn(async (host: HostRef) => ok(host.type === 'remote' ? remote : local));
  return { local, remote, client, dependencies: { runtimes: { client } } as never };
}

describe('session cleanup host routing', () => {
  it('SSH task kills go to the remote host', async () => {
    const { local, remote, client, dependencies } = hosts();
    const host = hostRef('remote', 'conn1');
    const scope = { taskId: 'task-1', projectId: 'project-1', hostRef: formatHostRef(host) };

    await killLifecycleAcpSessions(dependencies, db, scope, targets);
    await killLifecycleTerminalSessions(
      dependencies,
      db,
      scope,
      { workspacePath: '/home/dev/wt/one' },
      targets
    );

    expect(client).toHaveBeenCalledWith(host);
    expect(remote.acp.terminate).toHaveBeenCalledWith({ conversationId: 'acp-1' });
    expect(remote.tuiAgents.delete).toHaveBeenCalledWith({ conversationId: 'tui-1' });
    // The key a terminal on that machine was started with, or the kill finds nothing.
    expect(remote.terminals.kill).toHaveBeenCalledWith({
      key: {
        workspace: hostFileRefFromNativePath('/home/dev/wt/one', 'conn1'),
        id: 'project-1:task-1:terminal-1',
      },
    });
    expect(remote.terminals.killTmuxSessions).toHaveBeenCalledWith({
      sessionIdentities: ['project-1:task-1:terminal-1'],
      workspaceLabel: 'one',
    });
    expect(local.acp.terminate).not.toHaveBeenCalled();
    expect(local.tuiAgents.delete).not.toHaveBeenCalled();
    expect(local.terminals.kill).not.toHaveBeenCalled();
    expect(local.terminals.killTmuxSessions).not.toHaveBeenCalled();
  });

  it('local task kills stay on this computer', async () => {
    const { local, remote, dependencies } = hosts();
    const scope = { taskId: 'task-1', hostRef: formatHostRef(LOCAL_HOST_REF) };

    await killLifecycleTerminalSessions(
      dependencies,
      db,
      scope,
      { workspacePath: '/wt/one' },
      targets
    );

    expect(local.terminals.kill).toHaveBeenCalledOnce();
    expect(remote.terminals.kill).not.toHaveBeenCalled();
  });

  it('never falls back to local sessions when the remote host is unavailable', async () => {
    const { local, client, dependencies } = hosts();
    client.mockResolvedValue(err({ type: 'host-unavailable', message: 'offline' }) as never);
    const scope = { taskId: 'task-1', hostRef: formatHostRef(hostRef('remote', 'conn1')) };

    await expect(killLifecycleAcpSessions(dependencies, db, scope, targets)).rejects.toThrow(
      'offline'
    );
    await expect(
      killLifecycleTerminalSessions(dependencies, db, scope, {}, targets)
    ).rejects.toThrow('offline');
    expect(local.acp.terminate).not.toHaveBeenCalled();
    expect(local.terminals.killTmuxSessions).not.toHaveBeenCalled();
  });
});
