import { createRoot } from 'react-dom/client';
import '@vscode/codicons/dist/codicon.css';
import './styles.css';
import { App } from './App';
import { ready } from './bridge';

createRoot(document.getElementById('root')!).render(<App />);
ready();
