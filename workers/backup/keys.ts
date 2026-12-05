/** Where a mailbox snapshot lives in R2. One directory per backup, two objects. */
export function mailboxBackupKeys(mailboxId: string, backupId: string) {
	const base = `backups/${mailboxId}/${backupId}`;
	return {
		base,
		manifest: `${base}/manifest.json`,
		mbox: `${base}/messages.mbox`,
	};
}

/** Automatic snapshots run once a day; a manual one doesn't reset the clock. */
export const MAILBOX_BACKUP_INTERVAL_MS = 20 * 60 * 60 * 1000;
