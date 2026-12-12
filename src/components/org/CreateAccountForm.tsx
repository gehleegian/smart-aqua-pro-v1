import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { createUserAccount, type CreateAccountInput } from '../../services/orgService';

/** Task 1B: name + email form; the caller supplies role, organization and tanks. */
export default function CreateAccountForm({
  details, disabled, onDone, children,
}: {
  details: () => Omit<CreateAccountInput, 'fullName' | 'email'>;
  disabled?: boolean;
  onDone: (result: { message: string; failed: boolean }) => void;
  children?: React.ReactNode;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const result = await createUserAccount({ ...details(), fullName: fullName.trim(), email: email.trim() });
      onDone(result.emailSent
        ? { failed: false, message: `Account created. A temporary password was emailed to ${email.trim()}.` }
        : { failed: true, message: `Account created, but the email to ${email.trim()} could not be sent. Use "Resend temporary password".` });
      setFullName('');
      setEmail('');
    } catch (err) {
      onDone({ failed: true, message: err instanceof Error ? err.message : 'The account could not be created.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Full name" value={fullName} onChange={(event) => setFullName(event.target.value)} />
        <Input label="Email address" type="email" placeholder="name@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      {children}
      <p className="text-xs text-slate-400">They get a temporary password by email, valid for 72 hours, and must change it at first sign-in.</p>
      <Button type="submit" disabled={busy || disabled || !fullName.trim() || !email.trim()}>
        <UserPlus className="h-4 w-4" aria-hidden="true" /> {busy ? 'Creating…' : 'Create account'}
      </Button>
    </form>
  );
}
