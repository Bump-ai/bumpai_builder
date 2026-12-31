"use client";
import { useState } from 'react';
import { Button } from '@/components/ui/button';

export type Sharing = 'private' | 'people' | 'workspace';
export type SharingMember = { id: string; name: string; email?: string };

export function ConnectionAudience({ sharing, people, members, onSharing, onPeople, disabled, owner = 'You' }: {
  sharing: Sharing; people: string[]; members: SharingMember[]; onSharing: (mode: Sharing) => void;
  onPeople: (ids: string[]) => void; disabled?: boolean; owner?: string;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const filtered = members.filter(member => !people.includes(member.id) &&
    (member.name + ' ' + (member.email || '')).toLowerCase().includes(query.trim().toLowerCase()));
  const button = 'rounded-md border border-line px-2.5 py-1.5 text-xs font-medium hover:bg-surface-3';
  function makePrivate() { onPeople([]); onSharing('private'); setQuery(''); setSearching(false); }
  if (disabled) return <p className="mt-3 text-sm text-fg-muted">The connection owner manages sharing.</p>;
  if (sharing === 'private') return <div className="mt-3 space-y-2 text-sm">
    <p>Only the connection owner has access.</p>
    <Button type="button" variant="secondary" size="sm" onClick={() => onSharing('people')}>Share with others</Button>
  </div>;
  return <div className="mt-3 space-y-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><strong>{sharing === 'workspace' ? 'Entire workspace has access' : people.length + 1 + (people.length ? ' people with access' : ' person with access')}</strong>
      <button type="button" className={button} onClick={() => onSharing(sharing === 'workspace' ? 'people' : 'workspace')}>{sharing === 'workspace' ? 'Restrict to specific people' : 'Invite entire workspace'}</button></div>
    <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2"><span>{owner}</span><span className="text-xs text-fg-muted">Connection owner</span></div>
    {sharing === 'people' && <>
      <input aria-label="Add people by email" placeholder="Add people by email" className="w-full rounded-lg border border-line bg-surface-1 p-2"
        value={query} onFocus={() => setSearching(true)} onKeyDown={event => { if (event.key === 'Escape') setSearching(false); }} onChange={event => { setQuery(event.target.value); setSearching(true); }} />
      {searching && <div className="max-h-36 overflow-auto rounded-lg border border-line">{filtered.map(member => <button key={member.id} type="button" className="block w-full px-3 py-2 text-left hover:bg-surface-3" onClick={() => { onPeople([...people, member.id]); setQuery(''); setSearching(false); }}>{member.name}{member.email && member.email !== member.name && <span className="ml-2 text-xs text-fg-muted">{member.email}</span>}</button>)}
        {!filtered.length && <p className="p-2 text-fg-muted">No matching workspace members.</p>}</div>}
      {members.filter(member => people.includes(member.id)).map(member => <div key={member.id} className="flex items-center justify-between"><span>{member.name}</span>
        <button type="button" className={button} aria-label={'Remove ' + member.name} onClick={() => onPeople(people.filter(id => id !== member.id))}>Remove</button></div>)}
    </>}
    <p className="text-xs text-fg-muted">Removing access also restricts access to projects linked to this connection.</p>
    <button type="button" className={button} onClick={makePrivate}>{sharing === 'people' && !people.length ? 'Cancel sharing' : 'Make private'}</button>
  </div>;
}
