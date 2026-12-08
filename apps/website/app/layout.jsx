import { Footer, Header } from '../components/shell.jsx';
import { marketingOrigin, siteDescription, siteName, tagline } from '../lib/site.js';
import './styles.css';

const publicOrigin = marketingOrigin();

export const metadata = {
  metadataBase: new URL(publicOrigin || 'http://127.0.0.1:5175'),
  title: { default: `${siteName} | ${tagline}`, template: `%s | ${siteName}` },
  description: siteDescription,
  applicationName: siteName,
  robots: { index: Boolean(publicOrigin), follow: Boolean(publicOrigin) },
};

export default function RootLayout({ children }) {
  return (
    <html lang="en-PK">
      <body>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <Header />
        <main id="main-content">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
