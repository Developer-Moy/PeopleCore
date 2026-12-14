import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Instrument_Sans, Red_Hat_Text, Spline_Sans_Mono } from 'next/font/google';
import Providers from './providers';
import './globals.css';

// Self-hosted at build time by next/font, so pages make no runtime request to Google.
const body = Instrument_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--nf-body', display: 'swap' });
const head = Red_Hat_Text({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--nf-head', display: 'swap' });
const mono = Spline_Sans_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--nf-mono', display: 'swap' });

export const metadata: Metadata = {
  title: 'PeopleCore · DataPollex HRMS',
  description: 'DataPollex PeopleCore human resource management system',
  icons: { icon: '/icons/logo.svg' },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${head.variable} ${mono.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
