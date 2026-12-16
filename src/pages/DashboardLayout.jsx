import React, { useRef, useState } from 'react';
import dashboardMark from '../assets/dashboard-mark.svg';

export default function DashboardLayout({ children, rootRef, user, onLogout, onUserUpdated }) {
  const profileDialog = useRef(null);
  const usersDialog = useRef(null);
  const [profileName, setProfileName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [profileError, setProfileError] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [members, setMembers] = useState([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState('');
  const [membersNotice, setMembersNotice] = useState('');
  const [removingMemberId, setRemovingMemberId] = useState('');

  function openProfile() {
    setProfileName(user.name || user.username);
    setProfileEmail(user.email || '');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setProfileError('');
    profileDialog.current?.showModal();
  }

  async function saveProfile(event) {
    event.preventDefault();
    setProfileError('');
    if (newPassword !== confirmPassword) {
      setProfileError('The new passwords do not match.');
      return;
    }
    setProfileBusy(true);
    try {
      const response = await fetch('/api/auth/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: profileName,
          email: profileEmail,
          currentPassword,
          ...(newPassword ? { newPassword } : {})
        })
      });
      const account = await response.json();
      if (!response.ok) throw new Error(account.error || 'Could not update your profile.');
      onUserUpdated(account);
      profileDialog.current?.close();
    } catch (error) {
      setProfileError(error.message);
    } finally {
      setProfileBusy(false);
    }
  }

  async function loadMembers() {
    setMembersLoading(true);
    setMembersError('');
    setMembersNotice('');
    try {
      const response = await fetch('/api/admin/users');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load member accounts.');
      setMembers(result);
    } catch (error) {
      setMembersError(error.message);
    } finally {
      setMembersLoading(false);
    }
  }

  function openUsers() {
    usersDialog.current?.showModal();
    void loadMembers();
  }

  async function removeMember(member) {
    const confirmed = window.confirm(
      `Remove ${member.name || member.username}? Their projects will transfer to you, and their access to other projects will be revoked.`
    );
    if (!confirmed) return;
    setRemovingMemberId(member.id);
    setMembersError('');
    setMembersNotice('');
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not remove the member account.');
      setMembers(current => current.filter(account => account.id !== member.id));
      setMembersNotice(
        `Removed ${result.removedUser.username}. ${result.projectsTransferred} project(s) transferred; ${result.sharesRevoked} shared access grant(s) revoked.`
      );
    } catch (error) {
      setMembersError(error.message);
    } finally {
      setRemovingMemberId('');
    }
  }

  return (
    <div className="app-shell" ref={rootRef} data-user-id={user.id} data-user-name={user.name || user.username}>
      <aside className="sidebar" aria-label="Dashboard sidebar">
        <div className="sidebar-brand">
          <img src={dashboardMark} alt="" />
          <span className="nav-label">Workspace</span>
        </div>
        <nav className="sidebar-nav" aria-label="Main views">
          <button id="vc" className="nav-button" type="button" aria-label="Calendar" title="Calendar" aria-pressed="true">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></svg>
            <span className="nav-label">Calendar</span>
          </button>
          <button id="vp" className="nav-button" type="button" aria-label="Projects" title="Projects" aria-pressed="false">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M3 10h18" /></svg>
            <span className="nav-label">Projects</span>
          </button>
          {user.role === 'admin' && <button className="nav-button" type="button" aria-label="Manage users" title="Manage users" onClick={openUsers}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M20 8v6M23 11h-6" /></svg>
            <span className="nav-label">Manage users</span>
          </button>}
        </nav>
        <div className="sidebar-account">
          <div className="account-identity">
            <span className="account-avatar" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
            <span className="account-details">
              <strong>{user.name || user.username}</strong>
              <small>{user.role}</small>
            </span>
          </div>
          <button id="profile" type="button" aria-label="Edit profile" title="Edit profile" onClick={openProfile}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
            <span className="nav-label">Edit profile</span>
          </button>
          <button id="logout" type="button" aria-label="Sign out" title="Sign out" onClick={onLogout}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></svg>
            <span className="nav-label">Sign out</span>
          </button>
        </div>
      </aside>
      <main className="app-main">
        <header className="app-header">
          <div className="app-heading">
            <h1>Client work</h1>
            <p id="status" role="status">Loading saved tasks…</p>
          </div>
          <div className="header-actions">
            <button id="new" className="main" type="button">Add task</button>
            <span className="theme-switch" role="group" aria-label="Colour theme">
              <button className="ico" id="day" aria-label="Day mode" title="Day mode" type="button">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" /></svg>
              </button>
              <button className="ico" id="night" aria-label="Night mode" title="Night mode" type="button">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" /></svg>
              </button>
            </span>
          </div>
        </header>
        <div className="dashboard-content">{children}</div>
      </main>
      <dialog ref={profileDialog} className="profile-dialog" aria-labelledby="profile-title">
        <form onSubmit={saveProfile}>
          <div className="profile-heading">
            <h2 id="profile-title">Edit profile</h2>
            <button type="button" className="profile-close" aria-label="Close" onClick={() => profileDialog.current?.close()}>×</button>
          </div>
          <label htmlFor="profile-name">Name</label>
          <input id="profile-name" autoComplete="name" maxLength="100" required
            value={profileName} onChange={event => setProfileName(event.target.value)} />
          <label htmlFor="profile-email">Email address</label>
          <input id="profile-email" type="email" autoComplete="email" maxLength="254" required
            value={profileEmail} onChange={event => setProfileEmail(event.target.value)} />
          <label htmlFor="profile-current-password">Current password</label>
          <input id="profile-current-password" type="password" autoComplete="current-password" required
            value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
          <label htmlFor="profile-new-password">New password <span>(optional)</span></label>
          <input id="profile-new-password" type="password" autoComplete="new-password" minLength="12" maxLength="128"
            value={newPassword} onChange={event => setNewPassword(event.target.value)} />
          {newPassword && <>
            <label htmlFor="profile-confirm-password">Confirm new password</label>
            <input id="profile-confirm-password" type="password" autoComplete="new-password" minLength="12" maxLength="128"
              required value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} />
          </>}
          {profileError && <p className="auth-error" role="alert">{profileError}</p>}
          <div className="profile-actions">
            <button type="button" onClick={() => profileDialog.current?.close()}>Cancel</button>
            <button className="main" type="submit" disabled={profileBusy}>{profileBusy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </dialog>
      {user.role === 'admin' && <dialog ref={usersDialog} className="users-dialog" aria-labelledby="users-title">
        <div className="profile-heading">
          <h2 id="users-title">Manage users</h2>
          <button type="button" className="profile-close" aria-label="Close" onClick={() => usersDialog.current?.close()}>×</button>
        </div>
        <p className="users-help">Removing a member transfers their projects to your admin account and revokes their access to projects owned by other users. Existing shares on transferred projects are preserved.</p>
        {membersError && <p className="auth-error" role="alert">{membersError}</p>}
        {membersNotice && <p className="auth-message" role="status">{membersNotice}</p>}
        <div className="managed-user-list">
          {membersLoading
            ? <p role="status">Loading member accounts…</p>
            : members.length
              ? members.map(member => <div className="managed-user-row" key={member.id}>
                <div className="managed-user-details">
                  <strong>{member.name || member.username}</strong>
                  <span>@{member.username} · {member.email}</span>
                </div>
                <button type="button" className="remove-user" disabled={removingMemberId === member.id}
                  onClick={() => removeMember(member)}>
                  {removingMemberId === member.id ? 'Removing…' : 'Remove'}
                </button>
              </div>)
              : <p className="users-empty">No member accounts to manage.</p>}
        </div>
      </dialog>}
    </div>
  );
}
