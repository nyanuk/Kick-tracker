import { USER_ROLES, type UserRole } from '../../shared/chatMod.js';

const ROLE_TEXT: Record<UserRole, { label: string; description: string }> = {
  watch: { label: 'I watch', description: 'Streams, chat, drops and levels' },
  mod: { label: 'I moderate', description: 'Mod buttons, chat modes and a mod log in chat' },
  stream: { label: 'I stream', description: 'The same mod tools on your own channel' },
};

export interface RolePickerProps {
  roles: readonly UserRole[];
  disabled?: boolean;
  onChange: (roles: UserRole[]) => void;
}

/** Pick one or several of Watch, Mod and Stream. */
export function RolePicker({ roles, disabled, onChange }: RolePickerProps) {
  return (
    <div className="kd-stack kd-role-picker" role="group" aria-label="What you do on Kick">
      {USER_ROLES.map((role) => (
        <label key={role} className="kd-toggle-row">
          <div>
            <div style={{ fontWeight: 600 }}>{ROLE_TEXT[role].label}</div>
            <div className="kd-muted" style={{ fontSize: '12px' }}>
              {ROLE_TEXT[role].description}
            </div>
          </div>
          <input
            type="checkbox"
            checked={roles.includes(role)}
            disabled={disabled}
            onChange={(e) =>
              onChange(
                USER_ROLES.filter((r) => (r === role ? e.target.checked : roles.includes(r))),
              )
            }
          />
        </label>
      ))}
    </div>
  );
}
