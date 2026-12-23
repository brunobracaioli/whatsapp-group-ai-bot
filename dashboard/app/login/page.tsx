import { Suspense } from 'react';
import { LoginForm } from './login-form';

// Dynamic so the middleware nonce is stamped onto Next's inline scripts (a
// statically prerendered page has no per-request nonce → CSP would block them).
export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
