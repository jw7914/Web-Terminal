#!/usr/bin/env node
import { AuthManager } from './auth.js';

const command = (process.argv[2] || 'status').trim().toLowerCase();

function printUsage() {
  console.error('Usage: node server/authCli.js <setup-code|invite|reset|status>');
  console.error('');
  console.error('Commands:');
  console.error('  setup-code  Show or generate the one-time setup code (or 15-min invite if passkeys exist)');
  console.error('  invite      Generate a fresh 15-minute single-use device invite code');
  console.error('  reset       Remove all registered passkeys and generate a new bootstrap setup code');
  console.error('  status      Show registered passkey count, names, and setup code status');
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
    console.log('All registered passkeys have been cleared and existing sessions invalidated.');
    console.log('New one-time bootstrap setup code:');
    console.log('');
    console.log(`  ${code}`);
    console.log('');
    console.log(`Saved to:   ${auth.setupCodeFilePath}`);
    console.log(`Auth store: ${auth.authFilePath}`);
    break;
  }

  case 'status': {
    const summary = auth.getSummary();
    console.log(`Auth store:         ${summary.authFilePath}`);
    console.log(`Registered passkeys: ${summary.passkeyCount}`);
    if (summary.passkeys.length > 0) {
      for (const pk of summary.passkeys) {
        console.log(
          `  - ${pk.name} (id: ${pk.id.slice(0, 12)}..., device: ${pk.deviceType}${pk.backedUp ? ', synced' : ''}, lastUsed: ${pk.lastUsedAt || 'never'})`
        );
      }
    }
    if (summary.hasActiveSetupCode) {
      console.log(
        `Active setup code:  yes (${summary.setupCodeExpiresAt ? `expires ${summary.setupCodeExpiresAt}` : 'bootstrap, no expiry'})`
      );
    } else {
      console.log('Active setup code:  none');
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
