import React, { useEffect, useState } from 'react';
import Dashboard from './pages/Dashboard.jsx';
import dashboardMark from './assets/dashboard-mark.svg';

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [serverError, setServerError] = useState('');
  const adminMode = window.location.pathname === '/admin';

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me')
      .then(async response => {
        if (response.status === 401) return null;
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Could not check the sign-in status.');
        return body;
      })
      .then(account => {
        if (!active) return;
        if (account?.role === 'admin' && !adminMode) {
          window.location.replace('/admin');
          return;
        }
        if (account && adminMode && account.role !== 'admin') {
          setUser(null);
          return;
        }
        setUser(account);
      })
      .catch(error => { if (active) setServerError(error.message); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [adminMode]);

  async function logout() {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error || 'Could not sign out.');
      }
      setUser(null);
    } catch (error) {
      setServerError(error.message);
    }
  }

  if (checking) return <main className="auth-page"><p role="status">Connecting to the workspace…</p></main>;
  if (serverError) {
    return <main className="auth-page"><section className="auth-card">
      <h1>Workspace unavailable</h1>
      <p role="alert">{serverError}</p>
      <p>Start the local app with <code>npm run dev</code>, then refresh this page.</p>
    </section></main>;
  }
  if (!user) return <AuthPage onAuthenticated={setUser} adminMode={adminMode} />;
  return <Dashboard user={user} onLogout={logout} onUserUpdated={setUser} />;
}

function AuthPage({ onAuthenticated, adminMode }) {
  const [mode, setMode] = useState(adminMode ? 'login' : 'register');
  const [adminRegistrationEnabled, setAdminRegistrationEnabled] = useState(false);
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryStep, setRecoveryStep] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveredUsername, setRecoveredUsername] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!adminMode) return undefined;
    let active = true;
    fetch('/api/auth/admin/registration-status')
      .then(async response => {
        const status = await response.json();
        if (!response.ok) throw new Error(status.error || 'Could not check admin registration.');
        return status;
      })
      .then(status => { if (active) setAdminRegistrationEnabled(Boolean(status.enabled)); })
      .catch(requestError => { if (active) setError(requestError.message); });
    return () => { active = false; };
  }, [adminMode]);

  async function postJson(path, payload) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not complete the request.');
    return body;
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const path = adminMode
        ? mode === 'register' ? '/api/auth/admin/register' : '/api/auth/admin/login'
        : `/api/auth/${mode}`;
      const account = await postJson(path, {
        username,
        password,
        ...(mode === 'register' ? { email, name } : {}),
        ...(adminMode && mode === 'register' ? { setupToken } : {})
      });
      onAuthenticated(account);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function changeMode(next) {
    setMode(next);
    setError('');
    setMessage('');
    setRecoveryStep('');
    setSetupToken('');
  }

  function startRecovery() {
    setMode('login');
    setRecoveryStep('request');
    setRecoveryEmail('');
    setRecoveryCode('');
    setResetToken('');
    setError('');
    setMessage('');
  }

  function backToSignIn() {
    setRecoveryStep('');
    setRecoveryCode('');
    setResetToken('');
    setError('');
    setMessage('');
  }

  function usernameOnly() {
    setUsername(recoveredUsername);
    setPassword('');
    setRecoveryStep('');
    setRecoveryCode('');
    setResetToken('');
    setError('');
    setMessage('Username recovered. Sign in with your password.');
  }

  async function requestCode(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const result = await postJson('/api/auth/recovery/request', { email: recoveryEmail });
      setRecoveryStep('verify');
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const result = await postJson('/api/auth/recovery/verify', { email: recoveryEmail, code: recoveryCode });
      setRecoveredUsername(result.username);
      setResetToken(result.resetToken);
      setRecoveryStep('reset');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    if (newPassword !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const result = await postJson('/api/auth/recovery/reset', {
        email: recoveryEmail,
        resetToken,
        password: newPassword
      });
      setUsername(result.username);
      setPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setRecoveryStep('');
      setResetToken('');
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <img src={dashboardMark} alt="" className="auth-mark" />
          <span>Client work</span>
        </div>
        <h1 id="auth-title">{recoveryStep ? 'Recover your account' : adminMode ? mode === 'register' ? 'Register administrator' : 'Administrator sign in' : mode === 'register' ? 'Create account' : 'Sign in'}</h1>
        <p className="auth-intro">{recoveryStep ? 'Verify your email to recover your username or reset your password.' : adminMode ? mode === 'register' ? 'Use the private setup token to create an administrator account.' : 'Use an administrator account to manage the workspace.' : 'Sign in to your private workspace.'}</p>
        {!recoveryStep && <>
          {(!adminMode || adminRegistrationEnabled) && <div className="auth-tabs" role="tablist" aria-label="Account access">
            <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => changeMode('login')}>{adminMode ? 'Admin sign in' : 'Sign in'}</button>
            <button type="button" role="tab" aria-selected={mode === 'register'} onClick={() => changeMode('register')}>{adminMode ? 'Register admin' : 'Create account'}</button>
          </div>}
          <form onSubmit={submit}>
            <label htmlFor="auth-username">Username</label>
            <input id="auth-username" name="username" autoComplete="username" minLength="3" maxLength="32"
              required value={username} onChange={event => setUsername(event.target.value)} />
            {mode === 'register' && <>
              <label htmlFor="auth-name">Name</label>
              <input id="auth-name" name="name" autoComplete="name" maxLength="100"
                required value={name} onChange={event => setName(event.target.value)} />
              <label htmlFor="auth-email">Email address</label>
              <input id="auth-email" name="email" type="email" autoComplete="email" maxLength="254"
                required value={email} onChange={event => setEmail(event.target.value)} />
              {adminMode && <>
                <label htmlFor="admin-setup-token">Admin setup token</label>
                <input id="admin-setup-token" type="password" autoComplete="off" required
                  value={setupToken} onChange={event => setSetupToken(event.target.value)} />
              </>}
            </>}
            <label htmlFor="auth-password">Password</label>
            <input id="auth-password" name="password" type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              minLength={mode === 'register' ? 12 : undefined} maxLength="128" required
              value={password} onChange={event => setPassword(event.target.value)} />
            {mode === 'register' && <p className="auth-hint">{adminMode ? 'Use at least 12 characters. Keep the setup token private.' : 'Use at least 12 characters. New accounts are private members.'}</p>}
            {error && <p className="auth-error" role="alert">{error}</p>}
            {message && <p className="auth-message" role="status">{message}</p>}
            <button className="main auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'register' ? adminMode ? 'Register administrator' : 'Create account' : 'Sign in'}</button>
          </form>
          {mode === 'login' && <button className="auth-link" type="button" onClick={startRecovery}>Forgot username or password?</button>}
          {adminMode && <button className="auth-link" type="button" onClick={() => window.location.assign('/')}>Back to user sign in</button>}
        </>}
        {recoveryStep === 'request' && <form onSubmit={requestCode}>
          <label htmlFor="recovery-email">Email address</label>
          <input id="recovery-email" type="email" autoComplete="email" maxLength="254" required
            value={recoveryEmail} onChange={event => setRecoveryEmail(event.target.value)} />
          <p className="auth-hint">If an account uses this email, we will send a verification code.</p>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="main auth-submit" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send verification code'}</button>
          <button className="auth-link" type="button" onClick={backToSignIn}>Back to sign in</button>
        </form>}
        {recoveryStep === 'verify' && <form onSubmit={verifyCode}>
          <p className="auth-hint">{message || `If an account exists, a code was sent to ${recoveryEmail}.`}</p>
          <label htmlFor="recovery-code">6-digit verification code</label>
          <input id="recovery-code" type="text" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" maxLength="6" required value={recoveryCode}
            onChange={event => setRecoveryCode(event.target.value)} />
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="main auth-submit" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify code'}</button>
          <button className="auth-link" type="button" onClick={() => { setRecoveryStep('request'); setError(''); setMessage(''); }}>Use a different email</button>
          <button className="auth-link" type="button" onClick={backToSignIn}>Back to sign in</button>
        </form>}
        {recoveryStep === 'reset' && <form onSubmit={resetPassword}>
          <p className="auth-message" role="status">Username: <strong>{recoveredUsername}</strong></p>
          <label htmlFor="new-password">New password</label>
          <input id="new-password" type="password" autoComplete="new-password" minLength="12" maxLength="128"
            required value={newPassword} onChange={event => setNewPassword(event.target.value)} />
          <label htmlFor="confirm-password">Confirm new password</label>
          <input id="confirm-password" type="password" autoComplete="new-password" minLength="12" maxLength="128"
            required value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} />
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="main auth-submit" type="submit" disabled={busy}>{busy ? 'Updating…' : 'Reset password'}</button>
          <button className="auth-link" type="button" onClick={usernameOnly}>I only needed my username</button>
        </form>}
        {!recoveryStep && !adminMode && <p className="auth-footnote">Use your registered email when someone shares a project with you. Projects are private unless their owner shares them.</p>}
      </section>
    </main>
  );
}
