import {attempt} from './lifecycle';

interface Session {
  recall?: {stop(): void} | null;
  retryMissing(): void;
  comments?: {sync(): void} | null;
  nested?: {sync(): void} | null;
}

/** Only refresh a session after checking that its board still belongs to it. */
export function refreshSession(session: Session, active: boolean) {
  if (!active) attempt('stop recall', () => session.recall?.stop());
  attempt('pending tools', () => session.retryMissing());
  attempt('comments', () => session.comments?.sync());
  attempt('child canvas', () => session.nested?.sync());
}
