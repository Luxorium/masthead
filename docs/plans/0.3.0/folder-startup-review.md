# Part B. Folder startup review

The program observations are in [Approvals and folder check](approvals-and-folder-check.md).
The implementation is separate so it can be reviewed and released independently.

On upgrade, record each saved working folder's current startup items for its agent programs before
auto-resume. Check the launching program only. A new or changed item stops the launch before it
reaches that program. In bypass, allow rules are outside the review. Local and full devices can
read the review and answer. Start saves the hashes, rechecks them and releases the held work once.
Don't start restores a held composer message or ends the pending launch.

The [developer wiki](../../wiki/Folder-Startup-Review.md) describes the scan, limits, user-facing
decisions and verification. Formats remain settings 2, storage 2 and protocol 2. The optional
settings hashes stay on the server.
