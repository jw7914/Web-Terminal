#!/usr/bin/env node
import path from 'node:path';
import { AuthManager } from './auth.js';
import { SandboxManager } from './sandboxManager.js';

const command = (process.argv[2] || 'status').trim().toLowerCase();

function printUsage() {
  console.error(
    'Usage: node server/authCli.js <setup-code|invite|reset|status|assign-passkey>'
  );
  console.error('');
  console.error('Commands:');
  console.error(
    '  setup-code                                         Show or generate the one-time setup code (or 15-min invite if passkeys exist)'
  );
  console.error(
    '  invite                                             Generate a fresh 15-minute single-use device invite code'
  );
  console.error(
    '  reset                                              Remove all users/passkeys and generate a new bootstrap setup code'
  );
  console.error(
    '  status                                             Show registered users, passkeys, and setup code status'
  );
  console.error(
    '  assign-passkey <passkeyId> <username> [options]    Move a registered passkey to a new or existing user'
  );
  console.error(
    '      --role <member|admin>                          Role when creating a new user (default: member)'
  );
  console.error(
    '      --display-name <name>                          Display name for the user'
  );
}

const auth = new AuthManager({ authRequired: true });

switch (command) {
  case 'invite': {
    const { code, expiresAt } = auth.createInviteCode();
    console.log('Generated 15-minute single-use passkey invite code:');
    console.log('');
    console.log(`  ${code}`);
    console.log('');
    console.log(`Expires at: ${expiresAt}`);
    console.log(`Auth store: ${auth.authFilePath}`);
    break;
  }

  case 'setup-code': {
    const { code, expiresAt } = auth.ensureBootstrapCode();
    if (expiresAt) {
      console.log('Passkeys are already registered. Generated a 15-minute single-use invite code:');
      console.log('');
      console.log(`  ${code}`);
      console.log('');
      console.log(`Expires at: ${expiresAt}`);
    } else {
      console.log('One-time bootstrap passkey setup code:');
      console.log('');
      console.log(`  ${code}`);
      console.log('');
      console.log(`Saved to:   ${auth.setupCodeFilePath}`);
    }
    break;
  }

  case 'reset': {
    const { code } = auth.resetAllPasskeys();
    const workspacesDir =
      process.env.SANDBOX_WORKSPACES_DIR && process.env.SANDBOX_WORKSPACES_DIR.trim()
        ? path.resolve(process.env.SANDBOX_WORKSPACES_DIR.trim())
        : path.join(auth.dataDir, 'workspaces');
    const sandboxManager = new SandboxManager({ workspacesDir });
    const { stopped } = await sandboxManager
      .stopAllManagedContainers()
      .catch(() => ({ stopped: [] }));
    console.log('All registered passkeys and users have been cleared and existing sessions invalidated.');
    if (stopped.length > 0) {
      console.log(`Stopped ${stopped.length} sandbox container(s): ${stopped.join(', ')}`);
    }
    console.log('New one-time bootstrap setup code:');
    console.log('');
    console.log(`  ${code}`);
    console.log('');
    console.log(`Saved to:   ${auth.setupCodeFilePath}`);
    console.log(`Auth store: ${auth.authFilePath}`);
    break;
  }

  case 'assign-passkey': {
    const args = process.argv.slice(3);
    let passkeyId = '';
    let username = '';
    let role = 'member';
    let displayName;

    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--role' && i + 1 < args.length) {
        role = args[i + 1];
        i += 1;
      } else if (arg === '--display-name' && i + 1 < args.length) {
        displayName = args[i + 1];
        i += 1;
      } else if (!arg.startsWith('-')) {
        if (!passkeyId) passkeyId = arg;
        else if (!username) username = arg;
      }
    }

    if (!passkeyId || !username) {
      console.error('Error: assign-passkey requires <passkeyId> and <username>.\n');
      printUsage();
      process.exit(1);
    }

    try {
      const result = auth.assignPasskeyToUser(passkeyId, { username, displayName, role });
      console.log(
        `Assigned passkey "${result.passkey.name}" (${result.passkey.id}) to user @${result.user.username} (${result.user.displayName}, role: ${result.user.role}).`
      );
      console.log(`Auth store: ${auth.authFilePath}`);
    } catch (err) {
      console.error(`Error: ${err?.message || err}`);
      process.exit(1);
    }
    break;
  }

  case 'status': {
    const summary = auth.getSummary();
    console.log(`Auth store:          ${summary.authFilePath}`);
    console.log(`Registered users:    ${summary.userCount}`);
    if (summary.users.length > 0) {
      for (const u of summary.users) {
        console.log(
          `  - @${u.username} (${u.displayName}, role: ${u.role}, passkeys: ${u.passkeyCount}${u.disabled ? ', DISABLED' : ''})`
        );
      }
    }
    console.log(`Registered passkeys: ${summary.passkeyCount}`);
    if (summary.passkeys.length > 0) {
      for (const pk of summary.passkeys) {
        console.log(
          `  - ${pk.name} (id: ${pk.id.slice(0, 12)}..., user: @${pk.username}, device: ${pk.deviceType}${pk.backedUp ? ', synced' : ''}, lastUsed: ${pk.lastUsedAt || 'never'})`
        );
      }
    }
    if (summary.pendingInviteCount > 0) {
      console.log(`Pending invites:     ${summary.pendingInviteCount}`);
    }
    if (summary.hasActiveSetupCode) {
      console.log(
        `Active setup code:   yes (${summary.setupCodeExpiresAt ? `expires ${summary.setupCodeExpiresAt}` : 'bootstrap, no expiry'})`
      );
    } else {
      console.log('Active setup code:   none');
    }
    break;
  }

  case 'help':
  case '--help':
  case '-h': {
    printUsage();
    break;
  }

  default: {
    console.error(`Unknown command: ${command}\n`);
    printUsage();
    process.exit(1);
  }
}
