import type { Metadata } from 'next';
import './globals.css';

const title = 'Baza Content Engine';
const description = 'It writes the captions, picks the times and books the posts for every brand you run. You approve each video first, unless you let a brand post on its own.';

export const metadata: Metadata = {
  metadataBase: new URL('https://youtube.baza-boutique.com'),
  title,
  description,
  // The picture that shows when someone shares the link.
  openGraph: {
    title,
    description,
    images: [{ url: '/share-yes.jpg', width: 1200, height: 630, alt: 'Say yes. It gets posted. A stack of sample posts with a green tick, above a week with one post booked.' }],
  },
  twitter: { card: 'summary_large_image' },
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
