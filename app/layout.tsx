import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Figtree } from 'next/font/google';
import './globals.css';

const display = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-display' });
const text = Figtree({ subsets: ['latin'], variable: '--font-text' });

export const metadata: Metadata = {
  title: 'Twiggy Genie',
  description: 'Order food by chatting. Genie respects your diet, allergies and budget.',
};
export const viewport: Viewport = { themeColor: '#0d3b2e' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${text.variable}`}>
      <body>{children}</body>
    </html>
  );
}
