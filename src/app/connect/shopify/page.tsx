import { redirect } from 'next/navigation';
import { auth0 } from '@/lib/auth0';
import { ShopifyInstallPage } from '@/components/settings/shopify-install-page';

export const metadata = { title: 'Connect Shopify · Bump AI', robots: { index: false, follow: false } };
export default async function Page() {
  if (!await auth0.getSession()) redirect('/auth/login?returnTo=%2Fconnect%2Fshopify');
  return <ShopifyInstallPage />;
}
