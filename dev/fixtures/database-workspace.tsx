import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {BumpDataPanel} from '../../src/components/builder/data/bump-data-panel';
import {UsersPanel} from '../../src/components/builder/authentication/users-panel';
function Fixture(){
  const projectId=new URLSearchParams(location.search).get('project')!;
  const [view,setView]=React.useState<'data'|'users'>('data'),[prompt,setPrompt]=React.useState('');
  return <main className="min-h-screen bg-canvas text-fg"><header className="flex flex-wrap items-center gap-4 border-b border-line p-4"><strong>Local Database / Users acceptance fixture</strong><button onClick={()=>setView('data')}>Data</button><button onClick={()=>setView('users')}>Users</button><button onClick={()=>document.documentElement.classList.toggle('dark')}>Toggle theme</button></header>{prompt&&<p role="status" className="border-b border-line p-4">Queued app change: {prompt}</p>}{view==='data'?<BumpDataPanel projectId={projectId} active onUpdateApp={setPrompt} />:<UsersPanel projectId={projectId} active onAddAuthentication={setPrompt} />}</main>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
