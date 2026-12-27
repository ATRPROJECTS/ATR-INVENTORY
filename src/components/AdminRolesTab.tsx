import { useEffect, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { Eye, EyeOff } from 'lucide-react';
import type { RoleId, StaffAccount, UserProfile } from '../types';
import { ROLE_LABELS } from '../types';
import {
  auth,
  db,
  extractFriendlyError,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import { hashPassword } from '../lib/passwordHash';
import { normalizeUsername } from '../lib/utils';

interface AdminRolesTabProps {
  profile: UserProfile;
  ownerProfile: UserProfile;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function AdminRolesTab({ profile, ownerProfile, onNotify }: AdminRolesTabProps) {
  const [staff, setStaff] = useState<StaffAccount[]>([]);
  const [fullName, setFullName] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState<RoleId>('sales');
  const [creating, setCreating] = useState(false);

  const [resetTargetKey, setResetTargetKey] = useState<string | null>(null);
  const [currentOwnerPassword, setCurrentOwnerPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [showNextPassword, setShowNextPassword] = useState(false);
  const [updatingPassword, setUpdatingPassword] = useState(false);

  useEffect(() => {
    const q = query(collection(db, 'staff'), orderBy('username', 'asc'), limit(200));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setStaff(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<StaffAccount, 'id'>),
          })),
        );
      },
      (err) => {
        onNotify('error', extractFriendlyError(err, 'Could not load staff directory.'));
      },
    );
    return unsub;
  }, [onNotify]);

  async function handleAddStaff(e: React.FormEvent) {
    e.preventDefault();
    const cleanedName = fullName.trim();
    const cleanedUsername = normalizeUsername(userIdInput);

    if (!cleanedName) {
      onNotify('error', 'Enter full name.');
      return;
    }
    if (!cleanedUsername || cleanedUsername.length < 2) {
      onNotify('error', 'User ID must be at least 2 characters (letters, numbers, dot, hyphen, underscore).');
      return;
    }
    if (
      cleanedUsername === ownerProfile.username.toLowerCase() ||
      staff.some((u) => u.username.toLowerCase() === cleanedUsername)
    ) {
      onNotify('error', `User ID "${cleanedUsername}" already exists.`);
      return;
    }
    if (password.length < 4 || password.length > 128) {
      onNotify('error', 'Password must be at least 4 characters.');
      return;
    }

    setCreating(true);
    try {
      const passwordHash = await hashPassword(password);
      const now = serverTimestamp();
      await setDoc(doc(db, 'staff', cleanedUsername), {
        username: cleanedUsername,
        displayName: cleanedName,
        roleId,
        passwordHash,
        active: true,
        createdAt: now,
        createdBy: (ownerProfile.uid || profile.uid || 'owner').trim() || 'owner',
        updatedAt: now,
      });

      onNotify('success', `Created ${cleanedUsername} (${ROLE_LABELS[roleId]}) in database.`);
      setFullName('');
      setUserIdInput('');
      setPassword('');
      setRoleId('sales');
    } catch (err) {
      if (err instanceof Error && err.message.includes('permission-denied')) {
        try {
          handleFirestoreError(err, OperationType.CREATE, `staff/${cleanedUsername}`);
        } catch (wrapped) {
          onNotify('error', extractFriendlyError(wrapped, 'Could not create staff user.'));
          return;
        }
      }
      onNotify('error', extractFriendlyError(err, 'Could not create staff user.'));
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdateRole(target: StaffAccount, nextRole: RoleId) {
    if (profile.staffId === target.id && nextRole !== 'admin') {
      onNotify('error', 'You cannot remove your own Admin role.');
      return;
    }
    try {
      await updateDoc(doc(db, 'staff', target.id), {
        roleId: nextRole,
        updatedAt: serverTimestamp(),
      });
      onNotify('success', `Updated ${target.username} to ${ROLE_LABELS[nextRole]}.`);
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not update role.'));
    }
  }

  async function handleToggleActive(target: StaffAccount) {
    if (profile.staffId === target.id) {
      onNotify('error', 'Cannot deactivate the currently signed-in account.');
      return;
    }
    try {
      await updateDoc(doc(db, 'staff', target.id), {
        active: !target.active,
        updatedAt: serverTimestamp(),
      });
      onNotify(
        'success',
        `${target.username} marked ${!target.active ? 'Active' : 'Inactive'}.`,
      );
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not toggle user status.'));
    }
  }

  async function handleDeleteStaff(target: StaffAccount) {
    if (profile.staffId === target.id) {
      onNotify('error', 'Cannot delete the currently signed-in account.');
      return;
    }
    try {
      await deleteDoc(doc(db, 'staff', target.id));
      onNotify('success', `Removed ${target.username}.`);
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not remove user.'));
    }
  }

  function openResetPassword(key: string) {
    setResetTargetKey(key);
    setCurrentOwnerPassword('');
    setNextPassword('');
    setShowNextPassword(false);
  }

  function closeResetPassword() {
    setResetTargetKey(null);
    setCurrentOwnerPassword('');
    setNextPassword('');
    setShowNextPassword(false);
  }

  async function handleSaveOwnerPassword(e: React.FormEvent) {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || !user.email) {
      onNotify('error', 'Owner Firebase session is not active.');
      return;
    }
    if (nextPassword.length < 6) {
      onNotify('error', 'Owner Firebase password must be at least 6 characters.');
      return;
    }

    setUpdatingPassword(true);
    try {
      const cred = EmailAuthProvider.credential(user.email, currentOwnerPassword);
      await reauthenticateWithCredential(user, cred);
      await updatePassword(user, nextPassword);
      onNotify('success', `Password updated for ${ownerProfile.username}.`);
      closeResetPassword();
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not update Owner password.'));
    } finally {
      setUpdatingPassword(false);
    }
  }

  async function handleSaveStaffPassword(e: React.FormEvent, target: StaffAccount) {
    e.preventDefault();
    if (nextPassword.length < 4 || nextPassword.length > 128) {
      onNotify('error', 'Password must be at least 4 characters.');
      return;
    }

    setUpdatingPassword(true);
    try {
      const passwordHash = await hashPassword(nextPassword);
      await updateDoc(doc(db, 'staff', target.id), {
        passwordHash,
        updatedAt: serverTimestamp(),
      });
      onNotify('success', `Password updated for ${target.username}.`);
      closeResetPassword();
    } catch (err) {
      onNotify('error', extractFriendlyError(err, 'Could not update password.'));
    } finally {
      setUpdatingPassword(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
      <h2 className="text-xl font-bold text-slate-900">Create Users &amp; Assign Roles</h2>
      <p className="text-xs text-slate-500 mt-0.5">
        Only the <strong>Owner</strong> account uses Firebase Authentication. All other staff users
        and their passwords are stored directly in the database and can be updated anytime.
      </p>

      <form onSubmit={(e) => void handleAddStaff(e)} className="grid grid-cols-1 sm:grid-cols-5 gap-3 mt-4">
        <input
          type="text"
          required
          aria-label="Full Name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Full Name"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
        />
        <input
          type="text"
          required
          aria-label="User ID"
          value={userIdInput}
          onChange={(e) => setUserIdInput(e.target.value)}
          placeholder="User ID (e.g., sales1)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono bg-white"
        />
        <input
          type="password"
          required
          minLength={4}
          aria-label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password (min 4)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
        />
        <select
          aria-label="Assigned Role"
          value={roleId}
          onChange={(e) => setRoleId(e.target.value as RoleId)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-medium"
        >
          <option value="sales">Sales</option>
          <option value="store_keeper">Stock Keeper</option>
          <option value="admin">Admin</option>
        </select>
        <button
          type="submit"
          disabled={creating}
          className="bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-bold py-2 px-4 rounded-lg text-sm cursor-pointer whitespace-nowrap"
        >
          {creating ? 'Creating...' : '+ Create User'}
        </button>
      </form>

      <div className="mt-5 overflow-x-auto border border-slate-200 rounded-xl">
        <table className="w-full text-sm text-left min-w-[780px]">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
            <tr>
              <th className="px-3 py-2.5">Name</th>
              <th className="px-3 py-2.5">User ID</th>
              <th className="px-3 py-2.5">Assigned Role</th>
              <th className="px-3 py-2.5 text-center">Status</th>
              <th className="px-3 py-2.5 text-center">Password</th>
              <th className="px-3 py-2.5 text-center">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <tr className="bg-amber-50/40">
              <td className="px-3 py-2.5 font-semibold text-slate-900">
                {ownerProfile.displayName}{' '}
                <span className="ml-1 text-[11px] font-semibold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                  Owner Auth
                </span>
              </td>
              <td className="px-3 py-2.5 font-mono text-slate-700">{ownerProfile.username}</td>
              <td className="px-3 py-2.5 text-xs font-semibold text-slate-700">Admin</td>
              <td className="px-3 py-2.5 text-center">
                <span className="px-2.5 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800">
                  Active
                </span>
              </td>
              <td className="px-3 py-2.5 text-center">
                {resetTargetKey === '__OWNER__' ? (
                  <form
                    onSubmit={(e) => void handleSaveOwnerPassword(e)}
                    className="inline-flex flex-wrap items-center justify-center gap-1.5"
                  >
                    <input
                      type="password"
                      required
                      aria-label="Current Owner password"
                      placeholder="Current pass"
                      value={currentOwnerPassword}
                      onChange={(e) => setCurrentOwnerPassword(e.target.value)}
                      className="w-28 rounded-lg border border-slate-300 px-2 py-1 text-xs bg-white"
                    />
                    <div className="relative">
                      <input
                        type={showNextPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        aria-label="New Owner password"
                        placeholder="New (min 6)"
                        value={nextPassword}
                        onChange={(e) => setNextPassword(e.target.value)}
                        className="w-28 rounded-lg border border-slate-300 px-2 py-1 pr-6 text-xs bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNextPassword((prev) => !prev)}
                        aria-label={showNextPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        {showNextPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      </button>
                    </div>
                    <button
                      type="submit"
                      disabled={updatingPassword}
                      className="bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold px-2.5 py-1 rounded-lg text-xs cursor-pointer"
                    >
                      {updatingPassword ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      type="button"
                      disabled={updatingPassword}
                      onClick={closeResetPassword}
                      className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium px-2 py-1 rounded-lg text-xs cursor-pointer"
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => openResetPassword('__OWNER__')}
                    className="text-xs font-semibold text-amber-700 hover:underline cursor-pointer"
                  >
                    Update Password
                  </button>
                )}
              </td>
              <td className="px-3 py-2.5 text-center text-xs text-slate-400">Primary</td>
            </tr>

            {staff.map((u) => {
              const isResetting = resetTargetKey === u.id;
              return (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 font-semibold text-slate-900">{u.displayName}</td>
                  <td className="px-3 py-2.5 font-mono text-slate-700">{u.username}</td>
                  <td className="px-3 py-2.5">
                    <select
                      aria-label={`Role for ${u.username}`}
                      value={u.roleId}
                      disabled={profile.staffId === u.id}
                      onChange={(e) => void handleUpdateRole(u, e.target.value as RoleId)}
                      className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs bg-white font-medium disabled:opacity-60"
                    >
                      <option value="sales">Sales</option>
                      <option value="store_keeper">Stock Keeper</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <button
                      type="button"
                      onClick={() => void handleToggleActive(u)}
                      className={`px-2.5 py-0.5 rounded-md text-xs font-bold cursor-pointer ${
                        u.active
                          ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                          : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                      }`}
                    >
                      {u.active ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {isResetting ? (
                      <form
                        onSubmit={(e) => void handleSaveStaffPassword(e, u)}
                        className="inline-flex items-center gap-1.5"
                      >
                        <div className="relative">
                          <input
                            type={showNextPassword ? 'text' : 'password'}
                            required
                            minLength={4}
                            maxLength={128}
                            autoFocus
                            aria-label={`New password for ${u.username}`}
                            placeholder="New pass (min 4)"
                            value={nextPassword}
                            onChange={(e) => setNextPassword(e.target.value)}
                            className="w-36 rounded-lg border border-slate-300 px-2.5 py-1 pr-7 text-xs bg-white"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNextPassword((prev) => !prev)}
                            aria-label={showNextPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            {showNextPassword ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                        <button
                          type="submit"
                          disabled={updatingPassword}
                          className="bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold px-2.5 py-1 rounded-lg text-xs cursor-pointer"
                        >
                          {updatingPassword ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          disabled={updatingPassword}
                          onClick={closeResetPassword}
                          className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium px-2 py-1 rounded-lg text-xs cursor-pointer"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openResetPassword(u.id)}
                        className="text-xs font-semibold text-amber-700 hover:underline cursor-pointer"
                      >
                        Update Password
                      </button>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <button
                      type="button"
                      disabled={profile.staffId === u.id}
                      onClick={() => void handleDeleteStaff(u)}
                      className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-40 cursor-pointer"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
