# Sign in with Apple

Enable Sign in with Apple on the Apple Developer App ID for `com.churptree.app`, then refresh the iOS distribution provisioning profile. Create a Sign in with Apple key for that App ID.

Set these secrets on the Churp API before testing a signed build.

- `CHURP_APPLE_TEAM_ID` is the Apple Developer team identifier.
- `CHURP_APPLE_KEY_ID` is the Sign in with Apple key identifier.
- `CHURP_APPLE_PRIVATE_KEY` is the complete downloaded .p8 private key. An environment value with literal newline escapes is also accepted.

Keep the managed key vault secret or persistent key file in the encrypted backup procedure. The server uses it to encrypt Apple refresh tokens so access can be revoked after account deletion. If Apple is temporarily unavailable, revocations are retried from the database.

On an iPhone and iPad, create an account with Hide My Email and confirm Churp accepts the relay address while still running its normal name, birth date and family setup. Sign out and sign back in with Apple. Also test connecting Apple while signed in to an existing account and deleting an Apple-only test account. In Contacts, open the phone picker, deselect a contact and cancel the first time, then repeat and confirm the upload. Only the chosen entries should appear in Contacts.
