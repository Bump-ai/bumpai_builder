import { notFound } from 'next/navigation';
import { isLocalMode } from '../../../server/local/config';
import { LocalLoginForm } from './sign-in-form';

export default function LocalLoginPage() {
  if (!isLocalMode()) notFound();
  return <LocalLoginForm />;
}
