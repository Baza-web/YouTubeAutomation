import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Baza Content Engine',
  description: 'Multi-brand AI content pipeline — intake to publish.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* The two faces globals.css has always named; until now nothing loaded them, so the site fell back to the system font. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap"
        />
        <meta name="theme-color" content="#060714" />
      </head>
      <body>{children}</body>
    </html>
  );
}
