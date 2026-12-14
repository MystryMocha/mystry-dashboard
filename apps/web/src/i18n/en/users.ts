/** Account management in panel settings, administrators only (English primary table). */
export default {
  'users.title': 'Users',
  'users.you': 'You',
  'users.status.disabled': 'Disabled',
  'users.status.mustChangePassword': 'Must change password',
  'users.row.actions': 'Actions for {name}',
  'users.resetPassword': 'Reset Password',
  'users.disable': 'Disable',
  'users.enable': 'Enable',

  'users.create': 'New User',
  'users.create.password': 'Initial Password',
  'users.create.passwordHelp': 'At least 12 characters. They choose their own password after their first sign-in.',
  'users.create.submit': 'Create',

  'users.reset.title': 'Reset Password for {name}',
  'users.reset.passwordHelp': 'At least 12 characters. {name} is signed out on every device and chooses a new password at the next sign-in.',

  'users.disable.title': 'Disable {name}?',
  'users.disable.body': "{name} is signed out on every device right away, and open consoles close. They can't sign in until you enable the account again.",

  'users.delete.title': 'Delete {name}?',
  'users.delete.body': "The account can't be restored, and {name} is signed out on every device right away.",
} satisfies Record<string, string>;
