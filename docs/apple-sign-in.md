# Sign in with Apple

Enable Sign in with Apple on the Apple Developer App ID for `com.churptree.app`, then refresh the iOS distribution provisioning profile. Create a Sign in with Apple key for that App ID.

Set these secrets on the Churp API before testing a signed build.

- `CHURP_APPLE_TEAM_ID` is the Apple Developer team identifier.
- `CHURP_APPLE_KEY_ID` is the Sign in with Apple key identifier.
- `CHURP_APPLE_PRIVATE_KEY` is the complete downloaded .p8 private key. An environment value with literal newline escapes is also accepted.

Keep the managed key vault secret or persistent key file in the encrypted backup procedure. The server uses it to encrypt Apple refresh tokens so access can be revoked after account deletion. If Apple is temporarily unavailable, revocations are retried from the database.

On an iPhone and iPad, create an account with Hide My Email and confirm Churp accepts the relay address while still running its normal name, birth date and family setup. Sign out and sign back in with Apple. Also test connecting Apple while signed in to an existing account and deleting an Apple-only test account. In Contacts, open the phone picker, deselect a contact and cancel the first time, then repeat and confirm the upload. Only the chosen entries should appear in Contacts.

## Enable the webapp

In Apple Developer, create a Services ID for the webapp and enable Sign in with Apple. Group the Services ID with the existing primary App ID for `com.churptree.app` so both clients receive the same Apple user identifier. Register the domain `app.churptree.com` and this exact return URL.

```
https://app.churptree.com/auth/apple/web/callback
```

Keep the existing Apple key settings and add these Railway variables.

- `CHURP_APPLE_WEB_CLIENT_ID` is the Services ID identifier.
- `CHURP_APPLE_WEB_REDIRECT_URI` is the exact registered return URL.

Both web variables are required before Churp shows the web button. Keep the Services ID unchanged after launch so credentials issued through it remain revocable.

After deployment, sign in on the web using an Apple account already used in the iOS app, including a Hide My Email account. Confirm that the existing Churp account opens. Also test web signup, cancellation, linking from Account settings, and Apple confirmation in the account deletion dialog.
