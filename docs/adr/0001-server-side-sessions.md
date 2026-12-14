# Sessions are recorded server-side so they can be ended

Logout has to end the Session on the server (FR-1.6), so a JWT alone is no longer enough. Each token's `jti` points to a row in a `user_sessions` table, and a protected request is accepted only while that row exists. This replaces the SRS note under FR-1.6 that said issued tokens are never stored or revoked. Approved on 14 Dec 2026 ([issue #126](https://github.com/ahalnaji002/HCMS-Backend/issues/126)).

## Considered Options

- **Revoked-token table (`jti` deny list).** Ends one Session, but cannot find a user's other Sessions, so ending them on a password change would need a second mechanism.
- **`token_version` column on `users`.** Smallest change, but logout would end every Session of the user.

## Consequences

- One write per login and one primary-key lookup per protected request.
- Logout ends only the current Session. A password change ends every other Session of that user. Suspending an account ends all of them for good.
- Tokens issued before this change have no row and are rejected, so everyone signs in again once.
