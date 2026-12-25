/**
 * Granting and revoking administrator access from the command line.
 *
 * The Zuke server adds administrators only through an invitation that an
 * administrator made, so a fresh database has none until this grants the first
 * one. The screen also refuses to remove the person signed in and the last
 * administrator, and this removes either one.
 *
 * A person is named by their account name. Their `sub` comes from their
 * session, so they sign in once before they can be granted.
 *
 * Whoever runs this has the database credentials, so there is nobody to
 * authorise.
 */

import { grantAdminByAccountName, listAdmins, revokeAdminByAccountName } from "~/auth/admins.server"
import { closePool, getDb } from "~/db/client.server"

const USAGE = `usage:
  npm run admin:list
  npm run admin:grant  -- <account name>
  npm run admin:revoke -- <account name>`

const [command, accountName, ...rest] = process.argv.slice(2)
const db = getDb()

if (command === "list" && accountName === undefined) {
  const admins = await listAdmins(db)
  if (admins.length === 0) {
    console.log("no administrators")
  }
  for (const admin of admins) {
    console.log(`${admin.accountName}\t${admin.name}\t${admin.sub}\t${admin.since.toISOString()}`)
  }
} else if (command === "grant" && accountName !== undefined && rest.length === 0) {
  const result = await grantAdminByAccountName(db, accountName)
  if (result.outcome === "granted") {
    console.log(`granted ${accountName} (${result.sub})`)
  } else if (result.outcome === "already") {
    console.log(`${accountName} (${result.sub}) was already an administrator`)
  } else if (result.outcome === "not-signed-in") {
    console.error(`nobody is signed in as ${accountName}: sign in to the Zuke server with that account, then run this command again`)
    process.exitCode = 1
  } else {
    console.error(`more than one account is signed in as ${accountName} (${result.subs.join(", ")}): sign out of the account that no longer has the name, then run this command again`)
    process.exitCode = 1
  }
} else if (command === "revoke" && accountName !== undefined && rest.length === 0) {
  const subs = await revokeAdminByAccountName(db, accountName)
  if (subs.length === 0) console.log(`${accountName} was not an administrator`)
  for (const sub of subs) console.log(`revoked ${accountName} (${sub})`)
} else {
  console.error(USAGE)
  process.exitCode = 1
}

await closePool()
