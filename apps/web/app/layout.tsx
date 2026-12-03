import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Baza Content Engine',
  description: 'Multi-brand AI content pipeline — intake to publish.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
