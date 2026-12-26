'use client';

import { useEffect, useRef, useState } from 'react';
import { streamChat, type Cart, type Order, type TraceStep, type User } from './api';
import { useVoice } from './useVoice';

export interface ChatMessage { from: 'user' | 'genie' | 'update' | 'error'; text: string; trace?: TraceStep[]; running?: string }

const TOOL_TEXT: Record<string, string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Reading the menu', add_to_cart: 'Adding to cart',
  update_cart_item: 'Updating the cart', clear_cart: 'Emptying the cart', view_cart: 'Checking the cart',
  preview_order: 'Preparing the preview', place_order: 'Placing the order', track_order: 'Tracking the order',
  cancel_order: 'Cancelling the order', get_usual: 'Looking up your usual',
};

/** Suggestions change with the time of day in India. */
function ideas(user: User): string[] {
  const hour = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }));
  const meat = user.diet === 'nonveg';
  if (hour >= 5 && hour < 11) return ['Idli sambar for breakfast', 'Something spicy under ₹300', 'Kuch halka nashta'];
  if (hour < 16 && hour >= 11) return [meat ? 'Chicken biryani for two' : 'Veg biryani for two', 'A light lunch under ₹300', 'Kuch teekha, 300 ke andar'];
  if (hour < 19 && hour >= 16) return ['Chaat for the evening', 'Something sweet under ₹150', 'Pav bhaji, jaldi'];
  if (hour >= 19 && hour < 23) return [meat ? 'Butter chicken for dinner' : 'Dal makhani for dinner', 'Something spicy that arrives in 40 minutes', 'My usual'];
  return ['A late-night dessert', 'Something light', 'My usual'];
}

/** **bold** and line breaks only. Everything else stays plain text, so nothing can inject HTML. */
function RichText({ text }: { text: string }) {
  return text.split('\n').map((line, i) => (
    <p key={i}>{line.split(/\*\*(.+?)\*\*/g).map((part, j) => (j % 2 ? <strong key={j}>{part}</strong> : part))}</p>
  ));
}

function Trace({ steps, running }: { steps: TraceStep[]; running?: string }) {
  if (!steps.length && !running) return null;
  return (
    <ul className="trace" aria-label="What Genie did">
      {steps.map((s, i) => (
        <li key={i} className={s.ok ? '' : 'failed'}>
          <details>
            <summary><span>{TOOL_TEXT[s.tool] ?? s.tool}</span> <small>{s.summary}</small></summary>
            <code>{s.tool}({JSON.stringify(s.args)}) in {s.ms} ms</code>
          </details>
        </li>
      ))}
      {running && <li className="running">{TOOL_TEXT[running] ?? running}…</li>}
    </ul>
  );
}

interface Props {
  user: User;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  onCart: (c: Cart) => void;
  onOrder: (o: Order) => void;
  onTurnEnd: () => void;
}

export function Chat({ user, messages, setMessages, onCart, onOrder, onTurnEnd }: Props) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const voice = useVoice((heard) => void send(heard));

  useEffect(() => { void end.current?.scrollIntoView({ block: 'end' }); }, [messages, busy]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setDraft('');
    setBusy(true);
    setMessages((m) => [...m, { from: 'user', text: message }, { from: 'genie', text: '', trace: [] }]);
    // Edit the reply that is being streamed. Tracking updates may have been added after it.
    const patch = (change: (m: ChatMessage) => ChatMessage) =>
      setMessages((all) => { const i = all.findLastIndex((m) => m.from === 'genie'); return all.map((m, j) => (j === i ? change(m) : m)); });
    try {
      for await (const e of streamChat(message)) {
        if (e.type === 'text') patch((m) => ({ ...m, text: m.text + e.delta }));
        if (e.type === 'text_reset') patch((m) => ({ ...m, text: e.reply }));
        if (e.type === 'tool_start') patch((m) => ({ ...m, running: e.tool }));
        if (e.type === 'tool_end') patch((m) => ({ ...m, running: undefined, trace: [...(m.trace ?? []), e.step] }));
        if (e.type === 'cart') onCart(e.cart);
        if (e.type === 'error') throw new Error(e.message);
        if (e.type === 'done') {
          patch((m) => ({ ...m, text: e.reply, running: undefined }));
          if (e.order) onOrder(e.order);
          voice.speak(e.reply);
        }
      }
    } catch (err) {
      setMessages((m) => [...m.filter((x) => x.from !== 'genie' || x.text || x.trace?.length), { from: 'error', text: err instanceof Error ? err.message : 'Something went wrong.' }]);
    } finally {
      setBusy(false);
      onTurnEnd();
    }
  }

  const lastGenie = messages.findLast((m) => m.from === 'genie' || m.from === 'user');
  const awaitingYes = !busy && lastGenie?.from === 'genie' && /Reply \*\*yes\*\*/.test(lastGenie.text);

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" role="log" aria-live="polite">
        {messages.length === 0 && (
          <div className="intro">
            <h1>What are you craving, {user.name.split(' ')[0]}?</h1>
            <p>Say it your way, in English or Hinglish. I will find it, show you the total and wait for your yes.</p>
          </div>
        )}
        {messages.map((m, i) => (
          <article key={i} className={`msg ${m.from}`}>
            {m.trace && <Trace steps={m.trace} running={m.running} />}
            {m.text ? <RichText text={m.text} /> : m.from === 'genie' && !m.running && <p className="thinking">Thinking…</p>}
          </article>
        ))}
        {awaitingYes && (
          <div className="confirm">
            <button className="primary" onClick={() => send('yes')}>Yes, place it</button>
            <button onClick={() => send('no')}>Not now</button>
          </div>
        )}
        <div ref={end} />
      </div>

      {messages.length === 0 && (
        <div className="ideas">{ideas(user).map((t) => <button key={t} onClick={() => send(t)}>{t}</button>)}</div>
      )}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
        <label className="sr-only" htmlFor="message">Message Genie</label>
        <input id="message" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} autoComplete="off" placeholder={voice.listening ? 'Listening…' : 'Something spicy under ₹300, no peanuts'} />
        {voice.supported && (
          <button type="button" className={voice.listening ? 'on' : ''} aria-pressed={voice.listening} onClick={voice.toggleListening}>{voice.listening ? 'Stop' : 'Speak'}</button>
        )}
        <button className="primary" disabled={busy || !draft.trim()}>Send</button>
      </form>
      <div className="composer-notes">
        {voice.error ? <span role="alert">{voice.error}</span> : <span>Genie never orders without your yes.</span>}
        <label><input type="checkbox" checked={voice.speaking} onChange={voice.toggleSpeaking} /> Read replies aloud</label>
      </div>
    </section>
  );
}
