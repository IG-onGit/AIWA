import { useEffect, useState } from 'react';
import { call, vscode } from './bridge';
import { useEvent, useHost } from './hooks';
import { Icon } from './components/ui';
import { SetupPage } from './components/DataFolder';
import { t } from './i18n';
import { ChatPage } from './routes/Chat';
import { WorkflowsPage } from './routes/Workflows';
import { WorkflowEditor } from './routes/WorkflowEditor';
import { AgentsPage } from './routes/Agents';
import { AgentEditor } from './routes/AgentEditor';
import { ProfilePage } from './routes/profile/Profile';
import { SettingsPage } from './routes/Settings';
import type { CliStatusDto } from '../../src/shared/protocol';

export function useRoute(): [string, (r: string) => void] {
  const [route, setRoute] = useState<string>(vscode.getState()?.route ?? '/chat');
  const go = (r: string) => {
    setRoute(r);
    vscode.setState({ ...(vscode.getState() ?? {}), route: r });
  };
  useEvent((e) => {
    if (e.name === 'navigate') go(e.data.route);
  });
  return [route, go];
}

function CliPill({ cli, onRefresh }: { cli: CliStatusDto; onRefresh: () => void }) {
  const ok = cli.found && cli.signedIn && cli.supported;
  const text = ok
    ? t('cli.signedIn', { version: cli.version ?? '', method: cli.authMethod ? ` (${cli.authMethod})` : '' })
    : (cli.error ?? t('cli.unavailable'));
  return (
    <button className={`pill ${ok ? 'ok' : 'bad'}`} title={`${text} - ${t('cli.recheck')}`} onClick={onRefresh}>
      <Icon name={ok ? 'pass-filled' : 'warning'} /> <span>{ok ? text : text.length > 60 ? text.slice(0, 57) + '…' : text}</span>
    </button>
  );
}

const TAB_ICONS = { chat: 'comment-discussion', workflows: 'type-hierarchy', agents: 'robot', profile: 'account' };

export function App() {
  const [route, go] = useRoute();
  const state = useHost('state.get', undefined, ['settings']);
  const [cli, setCli] = useState<CliStatusDto | undefined>();
  useEvent((e) => {
    if (e.name === 'cli') setCli(e.data);
  });
  useEffect(() => {
    if (state.data) setCli((c) => c ?? state.data!.cli);
  }, [state.data]);

  if (state.loading || !state.data) return <div className="center muted">{t('loading')}</div>;
  const s = state.data;
  const [, section, arg] = route.split('/');
  const tab = (['workflows', 'agents', 'profile', 'settings'] as const).find((x) => x === section) ?? 'chat';

  return (
    <div className="app">
      <header className="topbar">
        <nav role="tablist">
          {(['chat', 'workflows', 'agents', 'profile'] as const).map((name) => (
            <button
              key={name}
              role="tab"
              aria-selected={tab === name}
              className={tab === name ? 'tab active' : 'tab'}
              onClick={() => go(`/${name}`)}
            >
              <Icon name={TAB_ICONS[name]} /> {t(`tab.${name}`)}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        {cli && <CliPill cli={cli} onRefresh={() => void call('cli.refresh').then(setCli)} />}
        <button
          className={tab === 'settings' ? 'icon-btn active' : 'icon-btn'}
          aria-label={t('settings')}
          title={t('settings')}
          onClick={() => go('/settings')}
        >
          <Icon name="gear" />
        </button>
      </header>
      <main>
        {!s.folder ? (
          <div className="center empty">
            <Icon name="folder-opened" size={40} />
            <h2>{t('noFolder.title')}</h2>
            <p className="muted">{t('noFolder.body')}</p>
            <button className="primary" onClick={() => void call('project.openFolder')}>
              {t('noFolder.button')}
            </button>
          </div>
        ) : !s.dataFolderReady && tab !== 'settings' ? (
          <SetupPage state={s} onSaved={state.reload} />
        ) : tab === 'chat' ? (
          <ChatPage key={arg ?? 'latest'} chatId={arg} go={go} state={s} />
        ) : tab === 'workflows' ? (
          arg ? (
            <WorkflowEditor key={arg} id={arg} go={go} />
          ) : (
            <WorkflowsPage go={go} />
          )
        ) : tab === 'agents' ? (
          arg ? (
            <AgentEditor key={arg} id={arg === 'new' ? null : arg} go={go} state={s} />
          ) : (
            <AgentsPage go={go} />
          )
        ) : tab === 'profile' ? (
          <ProfilePage view={arg} go={go} state={s} />
        ) : (
          <SettingsPage state={s} />
        )}
      </main>
    </div>
  );
}
