'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

// Public site key (inlined at build). When unset, the widget is skipped and the
// form still works — Supabase only enforces the captcha if it's enabled there.
const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id?: string) => void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function LoginForm() {
  const params = useSearchParams();
  const forbidden = params.get('error') === 'forbidden';
  const authError = params.get('error') === 'auth';
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [message, setMessage] = useState('');

  // Cloudflare Turnstile (bot protection). Verified server-side by Supabase Auth
  // (native captcha) — we render the widget and pass the single-use token.
  const [token, setToken] = useState<string | null>(null);
  const [scriptLoaded, setScriptLoaded] = useState(false);
  const widgetBoxRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);

  // Load the Turnstile API by injecting the <script> from here (trusted React
  // code). Under our `strict-dynamic` CSP, scripts inserted by an already-trusted
  // script are allowed without a per-tag nonce — a parser-inserted tag would be
  // blocked, so we must NOT use next/script for this.
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return;
    if (window.turnstile) {
      setScriptLoaded(true);
      return;
    }
    if (document.querySelector('script[data-turnstile]')) return;
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.defer = true;
    s.dataset.turnstile = 'true';
    s.onload = () => setScriptLoaded(true);
    document.head.appendChild(s);
  }, []);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !scriptLoaded || !window.turnstile || !widgetBoxRef.current) return;
    if (widgetIdRef.current) return; // render once
    widgetIdRef.current = window.turnstile.render(widgetBoxRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: (t: string) => setToken(t),
      'error-callback': () => setToken(null),
      'expired-callback': () => setToken(null),
      theme: 'dark',
    });
    return () => {
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [scriptLoaded]);

  const captchaRequired = Boolean(TURNSTILE_SITE_KEY);
  const canSubmit = status !== 'sending' && (!captchaRequired || Boolean(token));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus('sending');
    setMessage('');
    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback`,
        ...(token ? { captchaToken: token } : {}),
      },
    });
    if (error) {
      setStatus('error');
      setMessage('Não foi possível enviar o link. Tente novamente.');
      // Token is single-use — reset the widget for a fresh attempt.
      if (widgetIdRef.current) window.turnstile?.reset(widgetIdRef.current);
      setToken(null);
      return;
    }
    setStatus('sent');
  }

  return (
    <div className="login-wrap">
      <h1>WhatsApp Group Bot — Admin</h1>
      <p className="muted small">
        Entre com seu e-mail autorizado. Enviaremos um link de acesso (magic link).
      </p>

      {forbidden && (
        <div className="notice" style={{ borderColor: 'var(--danger)' }}>
          Este e-mail não tem permissão de acesso.
        </div>
      )}
      {authError && (
        <div className="notice" style={{ borderColor: 'var(--danger)' }}>
          Não foi possível concluir o login. Tente o link novamente.
        </div>
      )}

      {status === 'sent' ? (
        <div className="card">
          Link enviado para <strong>{email}</strong>. Abra o e-mail neste dispositivo para entrar.
        </div>
      ) : (
        <form onSubmit={onSubmit} className="card">
          <label className="small muted" htmlFor="email">
            E-mail
          </label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="voce@exemplo.com"
            style={{ margin: '6px 0 12px' }}
          />

          {captchaRequired && <div ref={widgetBoxRef} style={{ margin: '0 0 12px' }} />}

          <button className="primary" type="submit" disabled={!canSubmit}>
            {status === 'sending' ? 'Enviando…' : 'Enviar link de acesso'}
          </button>
          {status === 'error' && (
            <p className="small" style={{ color: 'var(--danger)' }}>
              {message}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
