'use client';

import { useEffect, useRef, useState } from 'react';

// The Web Speech API is not in TypeScript's DOM types; this is the part we use.
interface Recognition {
  lang: string;
  onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void;
  onend: () => void;
  onerror: (e: { error: string }) => void;
  start(): void;
  stop(): void;
}

/** Speech in and out using the browser's own engines. Nothing is recorded by Twiggy. */
export function useVoice(onHeard: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const recognition = useRef<Recognition | null>(null);

  useEffect(() => {
    setSupported('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
    return () => { recognition.current?.stop(); window.speechSynthesis?.cancel(); };
  }, []);

  function toggleListening() {
    if (listening) return recognition.current?.stop();
    const w = window as unknown as Record<string, new () => Recognition>;
    const rec = new (w.SpeechRecognition ?? w.webkitSpeechRecognition)!();
    rec.lang = 'en-IN'; // also understands most Hinglish
    rec.onresult = (e) => onHeard(e.results[0]![0]!.transcript);
    rec.onerror = (e) => setError(e.error === 'not-allowed' ? 'Allow the microphone to speak to Genie.' : 'I did not catch that. Try again.');
    rec.onend = () => setListening(false);
    recognition.current = rec;
    setError('');
    setListening(true);
    rec.start();
  }

  function speak(text: string) {
    if (!speaking || !window.speechSynthesis) return;
    const utterance = new SpeechSynthesisUtterance(text.replace(/\*\*|•/g, '').replace(/₹/g, 'rupees '));
    utterance.lang = 'en-IN';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  function toggleSpeaking() {
    if (speaking) window.speechSynthesis?.cancel();
    setSpeaking(!speaking);
  }

  return { supported, listening, speaking, error, toggleListening, toggleSpeaking, speak };
}
