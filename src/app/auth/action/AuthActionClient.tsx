'use client';

import dynamic from 'next/dynamic';

// Firebase Auth runs only in the browser.
const AuthAction = dynamic(() => import('../../../components/auth/AuthAction'), { ssr: false });

export default function AuthActionClient() {
  return <AuthAction />;
}
