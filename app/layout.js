import { Inter, Space_Grotesk } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-sans' });
const grotesk = Space_Grotesk({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-head' });

export const metadata = {
  title: 'HomeWatch AI · talk to your camera footage',
  description: 'Ask your security camera footage anything in plain English, by voice or text, and set alerts that only fire when something new happens.'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`${inter.variable} ${grotesk.variable}`}>
      <body>{children}</body>
    </html>
  );
}
