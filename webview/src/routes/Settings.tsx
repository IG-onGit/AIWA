import { call } from '../bridge';
import { errMsg, useHost, useToast } from '../hooks';
import { DataFolderForm } from '../components/DataFolder';
import { Icon, ModelSelect, Toast } from '../components/ui';
import type { AppState, SettingsDto } from '../../../src/shared/protocol';
import { FEATURE_HINTS } from '../../../src/claude/Capabilities';
import type { Capabilities } from '../../../src/claude/Capabilities';

export function SettingsPage({ state }: { state: AppState }) {
  const { data, reload } = useHost('state.get', undefined, ['settings']);
  const toast = useToast();
  const s = (data ?? state).settings;
  const cli = (data ?? state).cli;
  const set = async (p: Partial<SettingsDto>) => {
    try {
      await call('settings.set', p);
      reload();
    } catch (e) {
      toast.show(errMsg(e), true);
    }
  };
  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <DataFolderForm
        state={data ?? state}
        onSaved={() => {
          reload();
          toast.show('Data folder changed');
        }}
      />
      <section className="form">
        <label>
          Claude executable path (empty = auto-detect)
          <input defaultValue={s.claudePath} onBlur={(e) => e.target.value !== s.claudePath && void set({ claudePath: e.target.value })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.autoOpenPanel} onChange={(e) => void set({ autoOpenPanel: e.target.checked })} /> Open this page
          when the AIWA sidebar is shown
        </label>
        <div className="row">
          <label>
            Max concurrent agents
            <input
              type="number"
              min={1}
              defaultValue={s.maxConcurrency}
              onBlur={(e) => void set({ maxConcurrency: Math.max(1, Number(e.target.value) || 1) })}
            />
          </label>
          <label>
            Agent timeout (min)
            <input
              type="number"
              min={1}
              defaultValue={s.agentTimeoutMinutes}
              onBlur={(e) => void set({ agentTimeoutMinutes: Math.max(1, Number(e.target.value) || 30) })}
            />
          </label>
        </div>
        <div className="row">
          <label>
            Default model
            <ModelSelect value={s.defaultModel} onChange={(m) => m && void set({ defaultModel: m })} />
          </label>
          <label>
            Default effort
            <select value={s.defaultEffort} onChange={(e) => void set({ defaultEffort: e.target.value })}>
              {['low', 'medium', 'high', 'xhigh', 'max'].map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Sandbox for shell-enabled agents
          <select value={s.sandbox} onChange={(e) => void set({ sandbox: e.target.value as SettingsDto['sandbox'] })}>
            <option value="auto">auto - use when supported (warn otherwise)</option>
            <option value="required">required - refuse runs without it</option>
            <option value="off">off</option>
          </select>
        </label>
        {!(data ?? state).sandboxAvailable && (
          <p className="muted small">
            The Claude Code sandbox isn't available on this OS. Agents with shell access are not contained - use WSL for strict isolation.
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={s.loadUserClaudeConfig} onChange={(e) => void set({ loadUserClaudeConfig: e.target.checked })} />{' '}
          Let agents inherit my user CLAUDE.md, hooks and MCP servers
        </label>
      </section>
      <h2>Claude Code CLI</h2>
      <table className="grid compact">
        <tbody>
          <tr>
            <td>Path</td>
            <td>{cli.path ?? <span className="err">not found</span>}</td>
          </tr>
          <tr>
            <td>Version</td>
            <td>
              {cli.version ?? '?'} {cli.found && !cli.supported && <span className="badge red">unsupported - run `claude update`</span>}
            </td>
          </tr>
          <tr>
            <td>Auth</td>
            <td>
              {cli.signedIn ? `signed in (${cli.authMethod ?? 'unknown'})` : <span className="err">{cli.error ?? 'not signed in'}</span>}
            </td>
          </tr>
          {(Object.keys(cli.capabilities) as (keyof Capabilities)[])
            .filter((k) => k !== 'version')
            .map((k) => (
              <tr key={k}>
                <td>{k}</td>
                <td>
                  {cli.capabilities[k] ? (
                    <Icon name="check" />
                  ) : (
                    <span title={FEATURE_HINTS[k]}>
                      <Icon name="close" /> {FEATURE_HINTS[k] ?? ''}
                    </span>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      <div className="row">
        <button onClick={() => void call('cli.refresh').then(reload)}>
          <Icon name="refresh" /> Re-check CLI
        </button>
        <button
          onClick={() =>
            void call('project.createSample').then(
              () => toast.show('Sample agents and workflow created'),
              (e) => toast.show(errMsg(e), true),
            )
          }
        >
          Create sample workflow
        </button>
      </div>
      <p className="muted small">
        AIWA never handles your credentials - authentication is entirely Claude Code's. Runs count against your Claude plan's usage limits.
      </p>
      <Toast msg={toast.msg} />
    </div>
  );
}
