import type { Metadata } from 'next';
import AuthActionClient from './AuthActionClient';

export const metadata: Metadata = {
  title: 'Account action · SmartAqua Pro',
  robots: { index: false, follow: false },
};

// /auth/action?mode=verifyEmail|resetPassword&oobCode=...
// A real route outside the SPA page switch (src/app/page.tsx). Links in the
// branded emails sent by the sendVerificationEmail / requestPasswordReset
// callables land here.
export default function AuthActionPage() {
  return <AuthActionClient />;
}
