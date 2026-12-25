'use client';

import { useState } from 'react';
import { api } from './api';
import { Dialog } from './Dialog';

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState('');
  const [note, setNote] = useState('');
  const url = `${window.location.origin}/mcp`;
  const cursor = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  const desktop = JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization:\${TWIGGY_AUTH}`], env: { TWIGGY_AUTH: `Bearer ${token}` } } } }, null, 2);
  const create = () => api<{ token: string }>('/api/tokens', 'POST', {}).then((r) => setToken(r.token), (e: Error) => setNote(e.message));
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setNote('Copied.'), () => setNote('Could not copy. Select the text instead.'));

  return (
    <Dialog title="Order from your own assistant" onClose={onClose}>
      <p>Twiggy is an MCP server. Any assistant that supports MCP can search, fill your cart and order, with the same rules as this chat.</p>
      {!token ? (
        <button className="primary" onClick={create}>Create my token</button>
      ) : (
        <>
          <p className="hint">This token acts as you and is shown once. It works for 90 days.</p>
          <h3>Cursor</h3>
          <pre>{cursor}</pre>
          <button onClick={() => copy(cursor)}>Copy Cursor config</button>
          <h3>Claude Desktop</h3>
          <pre>{desktop}</pre>
          <button onClick={() => copy(desktop)}>Copy Claude config</button>
        </>
      )}
      <p role="status" className="hint">{note}</p>
    </Dialog>
  );
}
